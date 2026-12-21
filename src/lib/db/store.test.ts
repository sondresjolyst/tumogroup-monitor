import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MODEL_VERSION, type PageModel } from '@/lib/model/types';
import { migrations } from './schema';
import {
    applySchema,
    clearFailure,
    insertRun,
    promoteReport,
    pruneRuns,
    readCurrentReport,
    readLatest,
    readPageState,
    readRuns,
    recordRun,
    saveFailure,
    saveSuccess,
    type NewRun,
} from './store';

if (!process.env.TEST_DATABASE_URL) {
    throw new Error('TEST_DATABASE_URL is not set. Run these tests with npm run test:db.');
}

const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
const pageRole = 'tumogroup_monitor_readonly';

const model: PageModel = {
    modelVersion: MODEL_VERSION,
    counts: { needsApproval: 1, cooldown: 2, waiting: 3, otherPrs: 4, noReleaseDate: 5, problems: 6 },
    needsApproval: [],
    cooldown: [],
    waiting: [],
    otherPrs: [],
    problems: [],
};

const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);

let podCount = 0;

const newRun = (overrides: Partial<NewRun> = {}): NewRun => ({
    podName: `renovate-${++podCount}`,
    dryRun: false,
    startedAt: daysAgo(1),
    finishedAt: daysAgo(1),
    exitCode: 0,
    conclusion: 'success',
    report: { repositories: { a: 1 } },
    reportError: null,
    ...overrides,
});

async function record(run: NewRun, promote: boolean): Promise<string> {
    const id = await recordRun(pool, run, promote);
    if (!id) throw new Error('The run was not recorded');
    return id;
}

/** The tables as the GitHub Actions version of the job left them. */
async function createOldSchema() {
    await pool.query(`
        CREATE TABLE current_state (
            id boolean PRIMARY KEY DEFAULT true CHECK (id),
            model jsonb, report_run_id bigint, last_success_at timestamptz, last_error text, last_error_at timestamptz
        );
        INSERT INTO current_state (id, model, report_run_id, last_success_at) VALUES (true, '{"modelVersion":1}', 9002, now());
        CREATE TABLE runs (id bigint PRIMARY KEY, event text NOT NULL, started_at timestamptz NOT NULL, updated_at timestamptz NOT NULL, conclusion text, head_branch text);
        INSERT INTO runs VALUES (9002, 'schedule', now(), now(), 'success', 'main');
    `);
}

beforeAll(async () => {
    await pool.query(
        `DO $$ BEGIN
            IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${pageRole}') THEN CREATE ROLE ${pageRole}; END IF;
        END $$`,
    );
    // The bootstrap script does this in production. The schema itself names no role.
    await pool.query(`ALTER DEFAULT PRIVILEGES GRANT SELECT ON TABLES TO ${pageRole}`);
});

beforeEach(async () => {
    await pool.query('DROP TABLE IF EXISTS current_state, runs, schema_migrations');
    await applySchema(pool);
});

afterAll(async () => {
    await pool.end();
});

describe('applySchema', () => {
    it('can run twice without losing data', async () => {
        const id = await record(newRun(), true);
        await saveSuccess(pool, model, id, new Date('2026-11-01T10:00:00Z'));
        await applySchema(pool);
        expect((await readLatest(pool)).model).toEqual(model);
        expect((await readRuns(pool, 10)).map((run) => run.id)).toEqual([id]);
    });

    it('moves a database of the GitHub Actions version to the new runs table and drops the old history', async () => {
        await pool.query('DROP TABLE current_state, runs, schema_migrations');
        await createOldSchema();
        await applySchema(pool);
        expect(await readRuns(pool, 10)).toEqual([]);
        expect(await readLatest(pool)).toEqual({
            model: null,
            modelOutdated: false,
            reportRunId: null,
            lastSuccessAt: null,
            lastError: null,
            lastErrorAt: null,
        });
        const id = await record(newRun(), true);
        expect((await readLatest(pool)).reportRunId).toBe(id);
        const versions = await pool.query('SELECT version FROM schema_migrations ORDER BY version');
        expect(versions.rows.map((row) => row.version)).toEqual(migrations.map((migration) => migration.version));
    });

    it('lets jobs that start together migrate one at a time', async () => {
        await pool.query('DROP TABLE current_state, runs, schema_migrations');
        await createOldSchema();
        await Promise.all([applySchema(pool), applySchema(pool), applySchema(pool)]);
        expect((await pool.query('SELECT count(*)::int AS n FROM schema_migrations')).rows[0].n).toBe(migrations.length);
    });
});

describe('recordRun', () => {
    it('stores every field and gives the run a generated id', async () => {
        const startedAt = new Date('2026-11-01T20:30:00Z');
        const finishedAt = new Date('2026-11-01T20:41:00Z');
        const id = await record(newRun({ podName: 'renovate-29000000-abcde', startedAt, finishedAt, exitCode: 2, conclusion: 'failure', report: null, reportError: 'bad' }), false);
        expect(id).toMatch(/^[0-9a-f-]{36}$/);
        expect(await readRuns(pool, 10)).toEqual([
            {
                id,
                podName: 'renovate-29000000-abcde',
                dryRun: false,
                startedAt: startedAt.toISOString(),
                finishedAt: finishedAt.toISOString(),
                exitCode: 2,
                conclusion: 'failure',
                reportError: 'bad',
            },
        ]);
        expect((await pool.query('SELECT report FROM runs')).rows[0].report).toBeNull();
    });

    it('promotes the report only when asked', async () => {
        const first = await record(newRun(), true);
        await record(newRun({ dryRun: true, startedAt: daysAgo(0.5) }), false);
        expect((await readLatest(pool)).reportRunId).toBe(first);
        expect(await readCurrentReport(pool)).toEqual({ runId: first, raw: { repositories: { a: 1 } } });
    });

    it('never moves the current report back to a run that started earlier', async () => {
        const newer = await record(newRun({ startedAt: daysAgo(1) }), true);
        await record(newRun({ startedAt: daysAgo(2) }), true);
        expect((await readLatest(pool)).reportRunId).toBe(newer);
    });

    it('a second ingest of the same pod changes nothing and returns null', async () => {
        const first = await record(newRun({ podName: 'renovate-same' }), true);
        expect(await recordRun(pool, newRun({ podName: 'renovate-same', startedAt: new Date(), exitCode: 9, conclusion: 'failure' }), true)).toBeNull();
        const runs = await readRuns(pool, 10);
        expect(runs).toHaveLength(1);
        expect(runs[0]).toMatchObject({ id: first, exitCode: 0, conclusion: 'success' });
        expect((await readLatest(pool)).reportRunId).toBe(first);
    });

    it('two ingests at once leave the pointer on the newer run', async () => {
        await record(newRun({ startedAt: daysAgo(5) }), true);
        const older = await pool.connect();
        const newer = await pool.connect();
        try {
            await older.query('BEGIN');
            const olderId = await insertRun(older, newRun({ startedAt: daysAgo(2) }));
            await newer.query('BEGIN');
            const newerId = await insertRun(newer, newRun({ startedAt: daysAgo(1) }));
            // The older run takes the row first. The newer one must wait for it and then read what it left.
            await promoteReport(older, olderId!, daysAgo(2));
            const waiting = promoteReport(newer, newerId!, daysAgo(1));
            for (let attempt = 0; attempt < 100; attempt++) {
                const blocked = await pool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock'");
                if (blocked.rows[0].n > 0) break;
                await new Promise((resolve) => setTimeout(resolve, 20));
            }
            await older.query('COMMIT');
            await waiting;
            await newer.query('COMMIT');
            expect((await readLatest(pool)).reportRunId).toBe(newerId);
        } finally {
            older.release();
            newer.release();
        }
    });

    it('refuses a conclusion other than success or failure', async () => {
        await expect(record(newRun({ conclusion: 'cancelled' as never }), false)).rejects.toThrow(/check/);
    });
});

describe('readCurrentReport', () => {
    it('is null before any run is current', async () => {
        expect(await readCurrentReport(pool)).toBeNull();
    });

    it('is null when the current run is a dry run, even if the pointer was set by hand', async () => {
        const id = await record(newRun({ dryRun: true }), false);
        await pool.query('UPDATE current_state SET report_run_id = $1', [id]);
        expect(await readCurrentReport(pool)).toBeNull();
    });
});

describe('readLatest', () => {
    it('on an empty database returns nulls', async () => {
        expect(await readLatest(pool)).toEqual({
            model: null,
            modelOutdated: false,
            reportRunId: null,
            lastSuccessAt: null,
            lastError: null,
            lastErrorAt: null,
        });
    });

    it.each([
        ['no version', { counts: {} }],
        ['another version', { ...model, modelVersion: MODEL_VERSION + 1 }],
    ])('reads a stored model with %s as outdated, with no model', async (_name, stored) => {
        const id = await record(newRun(), true);
        await saveSuccess(pool, stored as unknown as PageModel, id, new Date('2026-11-01T10:00:00Z'));
        expect(await readLatest(pool)).toEqual({
            model: null,
            modelOutdated: true,
            reportRunId: id,
            lastSuccessAt: new Date('2026-11-01T10:00:00Z'),
            lastError: null,
            lastErrorAt: null,
        });
    });
});

describe('readPageState', () => {
    it('returns the state and runs', async () => {
        const id = await record(newRun(), true);
        await saveSuccess(pool, model, id, new Date('2026-11-01T10:00:00Z'));
        const page = await readPageState(pool, 10);
        expect(page.state?.model).toEqual(model);
        expect(page.runs.map((r) => r.id)).toEqual([id]);
    });

    it('before the first job has made the tables, reads as an empty state, not a failure', async () => {
        await pool.query('DROP TABLE current_state, runs');
        expect(await readPageState(pool, 10)).toEqual({
            state: { model: null, modelOutdated: false, reportRunId: null, lastSuccessAt: null, lastError: null, lastErrorAt: null },
            runs: [],
        });
    });

    it('before the new job has migrated the old tables, reads as an empty state, not a failure', async () => {
        await pool.query('DROP TABLE current_state, runs, schema_migrations');
        await createOldSchema();
        expect((await readPageState(pool, 10)).runs).toEqual([]);
    });

    it('still throws on other database errors', async () => {
        const failing = { query: () => Promise.reject(Object.assign(new Error('denied'), { code: '42501' })) } as unknown as Pool;
        await expect(readPageState(failing, 10)).rejects.toThrow('denied');
    });
});

describe('saveSuccess', () => {
    it('stores the model and clears last_error', async () => {
        const id = await record(newRun(), true);
        await saveFailure(pool, 'boom', new Date('2026-11-01T09:00:00Z'));
        expect(await saveSuccess(pool, model, id, new Date('2026-11-01T10:00:00Z'))).toBe(true);
        expect(await readLatest(pool)).toEqual({
            model,
            modelOutdated: false,
            reportRunId: id,
            lastSuccessAt: new Date('2026-11-01T10:00:00Z'),
            lastError: null,
            lastErrorAt: null,
        });
    });

    it('saves nothing when another report became current in the meantime', async () => {
        const older = await record(newRun({ startedAt: daysAgo(2) }), true);
        await record(newRun({ startedAt: daysAgo(1) }), true);
        expect(await saveSuccess(pool, model, older, new Date())).toBe(false);
        expect((await readLatest(pool)).model).toBeNull();
    });
});

describe('saveFailure', () => {
    it('on a fresh database sets the error and leaves the model null', async () => {
        await saveFailure(pool, 'boom', new Date('2026-11-01T11:00:00Z'));
        expect(await readLatest(pool)).toEqual({
            model: null,
            modelOutdated: false,
            reportRunId: null,
            lastSuccessAt: null,
            lastError: 'boom',
            lastErrorAt: new Date('2026-11-01T11:00:00Z'),
        });
    });

    it('still works if the seed row is missing', async () => {
        await pool.query('DELETE FROM current_state');
        await saveFailure(pool, 'boom', new Date('2026-11-01T11:00:00Z'));
        expect((await readLatest(pool)).lastError).toBe('boom');
    });

    it('keeps the last model', async () => {
        const id = await record(newRun(), true);
        await saveSuccess(pool, model, id, new Date('2026-11-01T10:00:00Z'));
        await saveFailure(pool, 'boom', new Date('2026-11-01T11:00:00Z'));
        expect(await readLatest(pool)).toMatchObject({ model, reportRunId: id, lastError: 'boom' });
    });
});

describe('clearFailure', () => {
    it('clears the error and keeps the rest', async () => {
        await saveFailure(pool, 'boom', new Date('2026-11-01T11:00:00Z'));
        await clearFailure(pool);
        expect(await readLatest(pool)).toMatchObject({ lastError: null, lastErrorAt: null });
    });
});

describe('pruneRuns', () => {
    it('deletes runs older than 90 days, but keeps the run that holds the current report', async () => {
        const current = await record(newRun({ startedAt: daysAgo(120) }), true);
        await record(newRun({ startedAt: daysAgo(91) }), false);
        const recent = await record(newRun({ startedAt: daysAgo(89) }), false);
        await pruneRuns(pool);
        expect((await readRuns(pool, 10)).map((r) => r.id)).toEqual([recent, current]);
    });
});

describe('readRuns', () => {
    it('returns the newest runs first, up to the limit', async () => {
        const a = await record(newRun({ startedAt: daysAgo(3) }), false);
        const b = await record(newRun({ startedAt: daysAgo(1) }), false);
        const c = await record(newRun({ startedAt: daysAgo(2) }), false);
        expect((await readRuns(pool, 2)).map((r) => r.id)).toEqual([b, c]);
        expect(a).toBeTruthy();
    });
});

describe('page role', () => {
    it('migrations name no role', () => {
        for (const migration of migrations) expect(migration.sql).not.toMatch(/GRANT/i);
    });

    it('can read', async () => {
        await record(newRun(), true);
        const client = await pool.connect();
        try {
            await client.query(`SET ROLE ${pageRole}`);
            expect((await client.query('SELECT model FROM current_state')).rowCount).toBe(1);
            expect((await client.query('SELECT id FROM runs')).rowCount).toBe(1);
        } finally {
            await client.query('RESET ROLE');
            client.release();
        }
    });

    it('cannot write', async () => {
        const client = await pool.connect();
        try {
            await client.query(`SET ROLE ${pageRole}`);
            await expect(client.query('UPDATE current_state SET last_error = $1', ['x'])).rejects.toThrow(/permission denied/);
            await expect(client.query('DELETE FROM runs')).rejects.toThrow(/permission denied/);
        } finally {
            await client.query('RESET ROLE');
            client.release();
        }
    });
});
