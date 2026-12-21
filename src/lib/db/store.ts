import type { Pool, PoolClient } from 'pg';
import { MODEL_VERSION, type PageModel, type RenovateRun, type RunConclusion } from '@/lib/model/types';
import { MIGRATION_LOCK, migrationTableSql, migrations } from './schema';

const UNDEFINED_TABLE = '42P01';
const UNDEFINED_COLUMN = '42703';

export interface LatestState {
    model: PageModel | null;
    /** A model is stored, but of another version, so the page cannot read it until the next refresh. */
    modelOutdated: boolean;
    reportRunId: string | null;
    lastSuccessAt: Date | null;
    lastError: string | null;
    lastErrorAt: Date | null;
}

/** A run as the ingest job records it. */
export interface NewRun {
    podName: string;
    dryRun: boolean;
    startedAt: Date;
    finishedAt: Date;
    exitCode: number | null;
    conclusion: RunConclusion;
    /** The report as Renovate wrote it, stored only when it passed the checks. */
    report: unknown | null;
    reportError: string | null;
}

export async function inTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

/** Applies the migrations that have not run yet. */
export async function applySchema(pool: Pool): Promise<void> {
    await inTransaction(pool, async (client) => {
        await client.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK]);
        await client.query(migrationTableSql);
        const done = new Set((await client.query<{ version: number }>('SELECT version FROM schema_migrations')).rows.map((row) => row.version));
        for (const migration of migrations) {
            if (done.has(migration.version)) continue;
            await client.query(migration.sql);
            await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [migration.version]);
        }
    });
}

/** Inserts a run, or returns null when a run of the same pod is already recorded. */
export async function insertRun(client: PoolClient, run: NewRun): Promise<string | null> {
    const inserted = await client.query<{ id: string }>(
        `INSERT INTO runs (pod_name, dry_run, started_at, finished_at, exit_code, conclusion, report, report_error)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
         ON CONFLICT (pod_name) DO NOTHING
         RETURNING id`,
        [
            run.podName,
            run.dryRun,
            run.startedAt,
            run.finishedAt,
            run.exitCode,
            run.conclusion,
            run.report === null ? null : JSON.stringify(run.report),
            run.reportError,
        ],
    );
    return inserted.rows[0]?.id ?? null;
}

/**
 * Makes the run's report the current one, unless a run that started later is already current. The
 * row lock makes a second ingest wait, and its update then reads the pointer the first one left.
 */
export async function promoteReport(client: PoolClient, id: string, startedAt: Date): Promise<void> {
    await client.query('SELECT report_run_id FROM current_state WHERE id FOR UPDATE');
    await client.query(
        `UPDATE current_state
         SET report_run_id = $1
         WHERE id
           AND (report_run_id IS NULL
                OR (SELECT started_at FROM runs WHERE runs.id = current_state.report_run_id) <= $2)`,
        [id, startedAt],
    );
}

/**
 * Records a run in one transaction. When `promote` is set its report becomes the current report.
 * A second ingest of the same pod changes nothing and returns null.
 */
export async function recordRun(pool: Pool, run: NewRun, promote: boolean): Promise<string | null> {
    return inTransaction(pool, async (client) => {
        const id = await insertRun(client, run);
        if (id === null) {
            const existing = await client.query<{ id: string }>('SELECT id FROM runs WHERE pod_name = $1', [run.podName]);
            if (!existing.rows[0]) throw new Error('The run of this pod is neither new nor recorded');
            return null;
        }
        if (promote) await promoteReport(client, id, run.startedAt);
        return id;
    });
}

/** Clears a saved failure, for a refresh that had nothing to do. */
export async function clearFailure(pool: Pool): Promise<void> {
    await pool.query('UPDATE current_state SET last_error = NULL, last_error_at = NULL WHERE id');
}

/** The report of the current run, which only a real and successful run can be. */
export async function readCurrentReport(pool: Pool): Promise<{ runId: string; raw: unknown } | null> {
    const result = await pool.query<{ id: string; report: unknown }>(
        `SELECT runs.id, runs.report
         FROM current_state JOIN runs ON runs.id = current_state.report_run_id
         WHERE NOT runs.dry_run AND runs.conclusion = 'success' AND runs.report IS NOT NULL`,
    );
    const row = result.rows[0];
    return row ? { runId: row.id, raw: row.report } : null;
}

/**
 * Saves the model only while the report it was built from is still the current one, so a refresh
 * that started before an ingest cannot put the older report back. Returns whether it saved.
 */
export async function saveSuccess(pool: Pool, model: PageModel, reportRunId: string, at: Date): Promise<boolean> {
    const result = await pool.query(
        `UPDATE current_state
         SET model = $1::jsonb, last_success_at = $3, last_error = NULL, last_error_at = NULL
         WHERE id AND report_run_id = $2`,
        [JSON.stringify(model), reportRunId, at],
    );
    return result.rowCount === 1;
}

export async function saveFailure(pool: Pool, message: string, at: Date): Promise<void> {
    await pool.query(
        `INSERT INTO current_state (id, last_error, last_error_at)
         VALUES (true, $1, $2)
         ON CONFLICT (id) DO UPDATE
         SET last_error = EXCLUDED.last_error, last_error_at = EXCLUDED.last_error_at`,
        [message, at],
    );
}

/** Deletes runs older than 90 days, but never the run that holds the current report. */
export async function pruneRuns(pool: Pool): Promise<void> {
    await pool.query(
        `DELETE FROM runs
         WHERE started_at < now() - interval '90 days'
           AND id IS DISTINCT FROM (SELECT report_run_id FROM current_state WHERE id)`,
    );
}

interface RunRecord {
    id: string;
    pod_name: string;
    dry_run: boolean;
    started_at: Date;
    finished_at: Date;
    exit_code: number | null;
    conclusion: RunConclusion;
    report_error: string | null;
}

/** The report column is left out, because it can be large and the page does not need it. */
export async function readRuns(pool: Pool, limit: number): Promise<RenovateRun[]> {
    const result = await pool.query<RunRecord>(
        `SELECT id, pod_name, dry_run, started_at, finished_at, exit_code, conclusion, report_error
         FROM runs ORDER BY started_at DESC, id DESC LIMIT $1`,
        [limit],
    );
    return result.rows.map((row) => ({
        id: row.id,
        podName: row.pod_name,
        dryRun: row.dry_run,
        startedAt: row.started_at.toISOString(),
        finishedAt: row.finished_at.toISOString(),
        exitCode: row.exit_code,
        conclusion: row.conclusion,
        reportError: row.report_error,
    }));
}

interface StateRecord {
    model: Partial<PageModel> | null;
    report_run_id: string | null;
    last_success_at: Date | null;
    last_error: string | null;
    last_error_at: Date | null;
}

export async function readLatest(pool: Pool): Promise<LatestState> {
    const result = await pool.query<StateRecord>(
        'SELECT model, report_run_id, last_success_at, last_error, last_error_at FROM current_state',
    );
    const row = result.rows[0];
    const current = row?.model?.modelVersion === MODEL_VERSION;
    return {
        model: current ? (row.model as PageModel) : null,
        modelOutdated: Boolean(row?.model) && !current,
        reportRunId: row?.report_run_id == null ? null : String(row.report_run_id),
        lastSuccessAt: row?.last_success_at ?? null,
        lastError: row?.last_error ?? null,
        lastErrorAt: row?.last_error_at ?? null,
    };
}

export interface PageState {
    state: LatestState;
    runs: RenovateRun[];
}

/**
 * Before the first job run has migrated the database, the tables are missing or of the old shape.
 * That is an empty state and not a failure.
 */
export async function readPageState(pool: Pool, runLimit: number): Promise<PageState> {
    try {
        const [state, runs] = await Promise.all([readLatest(pool), readRuns(pool, runLimit)]);
        return { state, runs };
    } catch (error) {
        const code = (error as { code?: unknown }).code;
        if (code !== UNDEFINED_TABLE && code !== UNDEFINED_COLUMN) throw error;
        return {
            state: { model: null, modelOutdated: false, reportRunId: null, lastSuccessAt: null, lastError: null, lastErrorAt: null },
            runs: [],
        };
    }
}
