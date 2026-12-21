import { mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NewRun } from '@/lib/db/store';
import { ingest, readRunFiles, type RunFiles } from './ingest';
import type { Store } from './db';

const report = JSON.parse(readFileSync(new URL('../lib/model/fixtures/report.json', import.meta.url), 'utf8'));
const now = new Date('2026-11-02T10:00:00Z');
const OLD_RUN = '00000000-0000-4000-8000-000000000001';
const NEW_RUN = '00000000-0000-4000-8000-000000000002';

const files = (overrides: Partial<RunFiles> = {}): RunFiles => ({
    startedAt: new Date('2026-11-01T20:30:00Z'),
    finishedAt: new Date('2026-11-01T20:41:00Z'),
    exitCode: 0,
    report: { raw: report },
    ...overrides,
});

let current: string;
let recorded: Array<{ run: NewRun; promote: boolean }>;
let store: Pick<Store, 'applySchema' | 'recordRun'>;
let log: ReturnType<typeof vi.fn<(message: string) => void>>;

beforeEach(() => {
    current = OLD_RUN;
    recorded = [];
    store = {
        applySchema: vi.fn(async () => {}),
        recordRun: vi.fn(async (run: NewRun, promote: boolean) => {
            recorded.push({ run, promote });
            if (promote) current = NEW_RUN;
            return NEW_RUN;
        }),
    };
    log = vi.fn<(message: string) => void>();
});

const run = (input: RunFiles, dryRun = false) => ingest({ store, log }, input, { podName: 'renovate-29000000-abcde', dryRun }, now);

describe('ingest', () => {
    it('records a real successful run and makes its report current', async () => {
        expect(await run(files())).toBe(0);
        expect(store.applySchema).toHaveBeenCalled();
        expect(recorded).toHaveLength(1);
        expect(recorded[0].promote).toBe(true);
        expect(recorded[0].run).toMatchObject({
            podName: 'renovate-29000000-abcde',
            dryRun: false,
            exitCode: 0,
            conclusion: 'success',
            reportError: null,
            startedAt: new Date('2026-11-01T20:30:00Z'),
            finishedAt: new Date('2026-11-01T20:41:00Z'),
        });
        expect(recorded[0].run.report).toEqual(report);
        expect(current).toBe(NEW_RUN);
    });

    it('a dry run is stored but never becomes the current report', async () => {
        expect(await run(files(), true)).toBe(0);
        expect(recorded[0].promote).toBe(false);
        expect(recorded[0].run).toMatchObject({ dryRun: true, conclusion: 'success' });
        expect(recorded[0].run.report).toEqual(report);
        expect(current).toBe(OLD_RUN);
    });

    it.each([3, 78, 124])("a run that exited with %i exits with Renovate's exit code and does not become current", async (code) => {
        expect(await run(files({ exitCode: code }))).toBe(code);
        expect(recorded[0].promote).toBe(false);
        expect(recorded[0].run).toMatchObject({ exitCode: code, conclusion: 'failure' });
        expect(current).toBe(OLD_RUN);
    });

    it('a missing exit code counts as a failure and exits 1', async () => {
        expect(await run(files({ exitCode: null }))).toBe(1);
        expect(recorded[0].promote).toBe(false);
        expect(recorded[0].run).toMatchObject({ exitCode: null, conclusion: 'failure' });
    });

    it('an invalid report is recorded with its error, is not stored, does not become current, and exits 1', async () => {
        expect(await run(files({ report: { raw: { problems: [], repositories: { 'a/b': { status: 3 } } } } }))).toBe(1);
        expect(recorded[0].promote).toBe(false);
        expect(recorded[0].run.report).toBeNull();
        expect(recorded[0].run.conclusion).toBe('failure');
        expect(recorded[0].run.reportError).toBe('The report has an unexpected format at repositories.a/b.status.');
        expect(current).toBe(OLD_RUN);
    });

    it('a missing report is recorded as a failure', async () => {
        expect(await run(files({ report: { error: 'The run wrote no report.' } }))).toBe(1);
        expect(recorded[0].run).toMatchObject({ conclusion: 'failure', reportError: 'The run wrote no report.', report: null });
    });

    it('a missing start time counts as a failure', async () => {
        expect(await run(files({ startedAt: null }))).toBe(1);
        expect(recorded[0].promote).toBe(false);
        expect(recorded[0].run.startedAt).toEqual(new Date('2026-11-01T20:41:00Z'));
    });

    it('exits 1 when the run cannot be recorded, without logging the error text', async () => {
        store.recordRun = vi.fn(async () => {
            throw Object.assign(new Error('postgres://u:hunter2@db'), { code: '57P01' });
        });
        expect(await run(files())).toBe(1);
        expect(JSON.stringify(log.mock.calls)).toContain('57P01');
        expect(JSON.stringify(log.mock.calls)).not.toContain('hunter2');
    });

    it('a start after the finish counts as a failure', async () => {
        expect(await run(files({ startedAt: new Date('2026-11-01T20:42:00Z') }))).toBe(1);
        expect(recorded[0].promote).toBe(false);
        expect(recorded[0].run.conclusion).toBe('failure');
    });

    it('a second ingest of the same pod changes nothing and still exits with the run result', async () => {
        store.recordRun = vi.fn(async () => null);
        expect(await run(files())).toBe(0);
        expect(JSON.stringify(log.mock.calls)).toContain('already recorded');
    });

    it('exits 1 when the database cannot be migrated', async () => {
        store.applySchema = vi.fn(async () => {
            throw new Error('down');
        });
        expect(await run(files())).toBe(1);
        expect(recorded).toEqual([]);
    });
});

describe('readRunFiles', () => {
    let dir: string;

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'ingest-test-'));
    });

    afterEach(() => {
        rmSync(dir, { recursive: true, force: true });
    });

    it('reads what the Renovate container wrote', async () => {
        writeFileSync(join(dir, 'started-at'), '2026-11-01T20:30:00Z\n');
        writeFileSync(join(dir, 'finished-at'), '2026-11-01T20:41:00Z\n');
        writeFileSync(join(dir, 'exit-code'), '0\n');
        writeFileSync(join(dir, 'report.json'), JSON.stringify({ a: 1 }));
        expect(await readRunFiles(dir)).toEqual({
            startedAt: new Date('2026-11-01T20:30:00Z'),
            finishedAt: new Date('2026-11-01T20:41:00Z'),
            exitCode: 0,
            report: { raw: { a: 1 } },
        });
    });

    it('reads missing or broken files as unknown', async () => {
        writeFileSync(join(dir, 'started-at'), 'yesterday');
        writeFileSync(join(dir, 'exit-code'), '-1');
        writeFileSync(join(dir, 'report.json'), '{"a":');
        expect(await readRunFiles(dir)).toEqual({
            startedAt: null,
            finishedAt: null,
            exitCode: null,
            report: { error: 'The report is not valid JSON.' },
        });
    });

    it.each(['2026-02-30T10:00:00Z', '2026-11-01T24:00:00Z', '2026-11-01T20:30:00.123Z', '2026-11-01 20:30:00Z', '2026-11-01T20:30:00+01:00'])(
        'reads the time %s as unknown, because it is not what date -u writes or does not read back the same',
        async (value) => {
            writeFileSync(join(dir, 'started-at'), `${value}\n`);
            expect((await readRunFiles(dir)).startedAt).toBeNull();
        },
    );

    it('reads a report over 32 MiB as an error without reading it, and the run is recorded as failed', async () => {
        const path = join(dir, 'report.json');
        writeFileSync(path, '');
        truncateSync(path, 32 * 1024 * 1024 + 1);
        const read = await readRunFiles(dir);
        expect(read.report).toEqual({ error: 'The report is larger than 32 MiB.' });
        writeFileSync(join(dir, 'started-at'), '2026-11-01T20:30:00Z');
        writeFileSync(join(dir, 'finished-at'), '2026-11-01T20:41:00Z');
        writeFileSync(join(dir, 'exit-code'), '0');
        expect(await run(await readRunFiles(dir))).toBe(1);
        expect(recorded[0].run).toMatchObject({ conclusion: 'failure', report: null, reportError: 'The report is larger than 32 MiB.' });
        expect(recorded[0].promote).toBe(false);
    });

    it('a report of exactly 32 MiB is read', async () => {
        const path = join(dir, 'report.json');
        writeFileSync(path, '');
        truncateSync(path, 32 * 1024 * 1024);
        expect((await readRunFiles(dir)).report).toEqual({ error: 'The report is not valid JSON.' });
    });

    it('reads an exit code over 255 as unknown', async () => {
        writeFileSync(join(dir, 'exit-code'), '256');
        expect((await readRunFiles(dir)).exitCode).toBeNull();
        expect((await readRunFiles(dir)).report).toEqual({ error: 'The run wrote no report.' });
    });
});
