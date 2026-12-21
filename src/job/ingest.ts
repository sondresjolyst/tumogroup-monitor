import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { isKubernetesName } from '@/lib/grafana';
import { redact } from '@/lib/redact';
import { ReportFormatError, parseReport } from '@/lib/report/schema';
import type { RunConclusion } from '@/lib/model/types';
import { describeError } from './errors';
import { createStore, openPool, type Store } from './db';

const DEFAULT_REPORT_DIR = '/report';
const MAX_REPORT_BYTES = 32 * 1024 * 1024;
/** The form `date -u +%Y-%m-%dT%H:%M:%SZ` writes, and nothing else. */
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const EXIT_CODE = /^\d{1,3}$/;

/** What the Renovate container left in the report directory. */
export interface RunFiles {
    startedAt: Date | null;
    finishedAt: Date | null;
    exitCode: number | null;
    /** The parsed JSON, or why there is none. */
    report: { raw: unknown } | { error: string };
}

async function readText(path: string): Promise<string | null> {
    try {
        return await readFile(path, 'utf8');
    } catch {
        return null;
    }
}

/** A time that does not read back the same, such as 30 February, counts as missing. */
function parseTime(text: string | null): Date | null {
    const value = text?.trim() ?? '';
    if (!TIMESTAMP.test(value)) return null;
    const date = new Date(value);
    if (!Number.isFinite(date.getTime()) || date.toISOString() !== value.replace('Z', '.000Z')) return null;
    return date;
}

function parseExitCode(text: string | null): number | null {
    const value = text?.trim() ?? '';
    if (!EXIT_CODE.test(value)) return null;
    const code = Number(value);
    return code <= 255 ? code : null;
}

async function readReport(path: string): Promise<RunFiles['report']> {
    let size: number;
    try {
        size = (await stat(path)).size;
    } catch {
        return { error: 'The run wrote no report.' };
    }
    if (size > MAX_REPORT_BYTES) return { error: 'The report is larger than 32 MiB.' };
    const text = await readText(path);
    if (text === null) return { error: 'The report could not be read.' };
    try {
        return { raw: JSON.parse(text) as unknown };
    } catch {
        return { error: 'The report is not valid JSON.' };
    }
}

export async function readRunFiles(dir: string): Promise<RunFiles> {
    return {
        startedAt: parseTime(await readText(join(dir, 'started-at'))),
        finishedAt: parseTime(await readText(join(dir, 'finished-at'))),
        exitCode: parseExitCode(await readText(join(dir, 'exit-code'))),
        report: await readReport(join(dir, 'report.json')),
    };
}

/** The report checks of the page, so a report that is stored here is one the refresh can use. */
function checkReport(report: RunFiles['report']): { raw: unknown; error: null } | { raw: null; error: string } {
    if ('error' in report) return { raw: null, error: report.error };
    try {
        parseReport(report.raw);
        return { raw: report.raw, error: null };
    } catch (error) {
        if (error instanceof ReportFormatError) return { raw: null, error: redact(`The report has an unexpected format at ${error.path}.`) };
        return { raw: null, error: 'The report could not be checked.' };
    }
}

export interface IngestSettings {
    podName: string;
    dryRun: boolean;
}

export interface IngestDeps {
    store: Pick<Store, 'applySchema' | 'recordRun'>;
    log?: (message: string) => void;
}

/**
 * Records the run and its report. The refresh job builds the page model from the current report, so
 * this job needs no GitHub access. Returns the exit code: Renovate's own when it failed, 1 when its
 * exit code is missing or the run could not be recorded, and 1 when Renovate passed but its report
 * could not be used.
 */
export async function ingest(deps: IngestDeps, files: RunFiles, settings: IngestSettings, now: Date): Promise<number> {
    const log = deps.log ?? console.log;
    const checked = checkReport(files.report);
    const timesKnown = files.startedAt !== null && files.finishedAt !== null && files.startedAt <= files.finishedAt;
    const conclusion: RunConclusion = files.exitCode === 0 && timesKnown && checked.error === null ? 'success' : 'failure';
    const finishedAt = files.finishedAt ?? now;
    const startedAt = files.startedAt ?? finishedAt;
    const promote = conclusion === 'success' && !settings.dryRun;
    if (files.exitCode === null) log('The run left no exit code, so it counts as failed.');
    if (!timesKnown) log('The run left no valid start and finish time, so it counts as failed.');
    if (checked.error) log(`The report was not stored: ${checked.error}`);

    let id: string | null;
    try {
        await deps.store.applySchema();
        id = await deps.store.recordRun(
            {
                podName: settings.podName,
                dryRun: settings.dryRun,
                startedAt,
                finishedAt,
                exitCode: files.exitCode,
                conclusion,
                report: checked.raw,
                reportError: checked.error,
            },
            promote,
        );
    } catch (error) {
        log(`Could not record the run (${describeError(error)}).`);
        return 1;
    }
    if (id === null) {
        log(`The run of pod ${settings.podName} was already recorded, so nothing changed.`);
    } else {
        log(`Recorded ${settings.dryRun ? 'dry run' : 'run'} ${id} from pod ${settings.podName} as ${conclusion}${promote ? ', with the current report' : ''}.`);
    }

    if (files.exitCode === null) return 1;
    if (files.exitCode !== 0) return files.exitCode;
    return conclusion === 'success' ? 0 : 1;
}

export async function main(env: Record<string, string | undefined>, makeStore: (pool: Pool) => Store = createStore): Promise<number> {
    if (!env.DATABASE_URL) {
        console.error('DATABASE_URL is not set.');
        return 1;
    }
    const podName = env.POD_NAME?.trim() ?? '';
    if (!isKubernetesName(podName)) {
        console.error('POD_NAME is not set to a pod name.');
        return 1;
    }
    // Only "full" is named in the contract, so any other value is a dry run too. It is never made current.
    const dryRun = Boolean(env.RENOVATE_DRY_RUN?.trim());
    const files = await readRunFiles(env.REPORT_DIR?.trim() || DEFAULT_REPORT_DIR);
    const namespace = env.POD_NAMESPACE?.trim();
    console.log(`Reading the run of pod ${namespace && isKubernetesName(namespace) ? `${namespace}/` : ''}${podName}.`);
    let pool: Pool | null = null;
    try {
        pool = openPool(env.DATABASE_URL);
        const store = makeStore(pool);
        return await ingest({ store }, files, { podName, dryRun }, new Date());
    } catch (error) {
        console.error(`Job failed (${describeError(error)}).`);
        return 1;
    } finally {
        await pool?.end().catch(() => {});
    }
}
