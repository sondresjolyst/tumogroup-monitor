import { Pool } from 'pg';
import {
    applySchema,
    pruneRuns,
    readCurrentReport,
    recordRun,
    saveFailure,
    saveSuccess,
    type NewRun,
} from '@/lib/db/store';
import type { PageModel } from '@/lib/model/types';

export interface Store {
    applySchema(): Promise<void>;
    pruneRuns(): Promise<void>;
    readCurrentReport(): Promise<{ runId: string; raw: unknown } | null>;
    recordRun(run: NewRun, promote: boolean): Promise<string>;
    saveSuccess(model: PageModel, reportRunId: string, at: Date): Promise<boolean>;
    saveFailure(message: string, at: Date): Promise<void>;
}

export function createStore(pool: Pool): Store {
    return {
        applySchema: () => applySchema(pool),
        pruneRuns: () => pruneRuns(pool),
        readCurrentReport: () => readCurrentReport(pool),
        recordRun: (run, promote) => recordRun(pool, run, promote),
        saveSuccess: (model, reportRunId, at) => saveSuccess(pool, model, reportRunId, at),
        saveFailure: (message, at) => saveFailure(pool, message, at),
    };
}

export function openPool(databaseUrl: string): Pool {
    const pool = new Pool({
        connectionString: databaseUrl,
        connectionTimeoutMillis: 30_000,
        statement_timeout: 60_000,
        query_timeout: 60_000,
    });
    pool.on('error', () => {});
    return pool;
}
