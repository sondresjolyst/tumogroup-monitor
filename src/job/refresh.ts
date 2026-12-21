import { Pool } from 'pg';
import { GitHubError, createClient, redact, type GitHubClient } from '@/lib/github/client';
import { buildModel } from '@/lib/model/build';
import { sanitizeModel } from '@/lib/model/sanitize';
import { ReportFormatError, parseReport } from '@/lib/report/schema';
import { createStore, openPool, type Store } from './db';
import { describeError } from './errors';

export { createStore, describeError, type Store };

export interface RefreshDeps {
    client: GitHubClient;
    store: Store;
    log?: (message: string) => void;
}

/** Builds the text shown on the page. It names what failed and never echoes raw error text. */
export function safeMessage(error: unknown): string {
    let message: string;
    if (error instanceof ReportFormatError) {
        message = `The Renovate report has an unexpected format at ${error.path}.`;
    } else if (error instanceof GitHubError) {
        message = `${error.message}.`;
    } else {
        message = 'The refresh failed for an unexpected reason. See the job log for the error code.';
    }
    return redact(message);
}

/**
 * Builds the page model from the current report and the open pull requests. Before any run has
 * stored a report there is nothing to build, which is not a failure.
 */
export async function refresh(deps: RefreshDeps, now: Date): Promise<void> {
    const { client, store } = deps;
    const log = deps.log ?? console.log;
    try {
        await store.applySchema();
        await store.pruneRuns();
        const current = await store.readCurrentReport();
        if (!current) {
            await store.clearFailure();
            log('No Renovate run has stored a report yet, so there is nothing to refresh.');
            return;
        }
        const report = parseReport(current.raw);
        const prs = await client.listOpenRenovatePrs();
        const model = sanitizeModel(buildModel(report, prs, now));
        if (await store.saveSuccess(model, current.runId, now)) {
            log(`Saved the page model from run ${current.runId} with ${prs.length} open pull requests.`);
        } else {
            log('A newer report became current during the refresh, so this model was not saved.');
        }
    } catch (error) {
        const message = safeMessage(error);
        log(`Refresh failed: ${message} (${describeError(error)})`);
        try {
            await store.saveFailure(message, now);
        } catch {
            log('Could not save the failure message.');
        }
        throw error;
    }
}

/** Returns the process exit code. */
export async function runJob(deps: RefreshDeps, now: Date): Promise<number> {
    const log = deps.log ?? console.log;
    try {
        await refresh(deps, now);
        return 0;
    } catch {
        log('Job failed.');
        return 1;
    }
}

/** Creates the GitHub client, or saves why it could not and returns null. */
export async function clientOrFailure(env: Record<string, string | undefined>, store: Store): Promise<GitHubClient | null> {
    try {
        return createClient(env);
    } catch (error) {
        const message = safeMessage(error);
        console.error(`Job failed: ${message} (${describeError(error)})`);
        try {
            await store.applySchema();
            await store.saveFailure(message, new Date());
        } catch (saveError) {
            console.error(`Could not save the failure message (${describeError(saveError)}).`);
        }
        return null;
    }
}

export async function main(env: Record<string, string | undefined>, makeStore: (pool: Pool) => Store = createStore): Promise<number> {
    if (!env.DATABASE_URL) {
        console.error('DATABASE_URL is not set.');
        return 1;
    }
    let pool: Pool | null = null;
    try {
        pool = openPool(env.DATABASE_URL);
        const store = makeStore(pool);
        const client = await clientOrFailure(env, store);
        if (!client) return 1;
        return await runJob({ client, store }, new Date());
    } catch (error) {
        console.error(`Job failed (${describeError(error)}).`);
        return 1;
    }
    finally {
        await pool?.end().catch(() => {});
    }
}
