// Runs the bundled jobs as the pod does, against Postgres and a fake GitHub.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { Pool } from 'pg';
import { fakeAppId, fakeClientId, fakeKey, fakePrNode, fakeToken, newFakeState, startFakeGitHub, type FakeState } from '../src/lib/github/fake-github';

const databaseUrl = process.env.E2E_JOBS_DATABASE_URL;
// Playwright runs from the repository root and loads specs as CommonJS.
const root = process.cwd();
const report = readFileSync(join(root, 'src/lib/model/fixtures/report.json'), 'utf8');

test.describe.configure({ mode: 'serial' });
test.skip(!databaseUrl, 'E2E_JOBS_DATABASE_URL is not set');

let state: FakeState;
let server: Server;
let githubUrl: string;
let pool: Pool;
let dir: string;

test.beforeAll(async () => {
    state = newFakeState();
    state.prPages = [[fakePrNode(1), fakePrNode(2)]];
    ({ server, url: githubUrl } = await startFakeGitHub(state));
    pool = new Pool({ connectionString: databaseUrl });
    dir = mkdtempSync(join(tmpdir(), 'monitor-jobs-'));
});

test.afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
    rmSync(dir, { recursive: true, force: true });
});

/** Runs a bundle without blocking, so the fake GitHub in this process can answer it. */
function runJob(file: string, env: Record<string, string>): Promise<{ code: number; output: string }> {
    return new Promise((resolve) => {
        const child = spawn(process.execPath, [file], { cwd: root, env: { PATH: process.env.PATH ?? '', SYSTEMROOT: process.env.SYSTEMROOT ?? '', NODE_ENV: 'production', ...env } });
        let output = '';
        child.stdout.on('data', (chunk) => (output += chunk));
        child.stderr.on('data', (chunk) => (output += chunk));
        child.on('close', (code) => resolve({ code: code ?? 1, output }));
    });
}

interface ReportDir {
    startedAt?: string;
    finishedAt?: string;
    exitCode?: string;
    report?: string;
}

let runCount = 0;

/** Writes what the Renovate container leaves behind and runs the ingest job on it. */
async function ingest(files: ReportDir, dryRun = '') {
    runCount++;
    const reportDir = join(dir, `run-${runCount}`);
    mkdirSync(reportDir);
    const write = (name: string, value: string | undefined) => value !== undefined && writeFileSync(join(reportDir, name), value);
    const started = new Date(Date.now() - (60 - runCount) * 60_000);
    write('started-at', files.startedAt ?? `${started.toISOString().slice(0, 19)}Z\n`);
    write('finished-at', files.finishedAt ?? `${new Date(started.getTime() + 300_000).toISOString().slice(0, 19)}Z\n`);
    write('exit-code', files.exitCode);
    write('report.json', files.report);
    const result = await runJob('job/ingest.mjs', {
        DATABASE_URL: databaseUrl ?? '',
        REPORT_DIR: reportDir,
        POD_NAME: `renovate-e2e-${runCount}`,
        POD_NAMESPACE: 'renovate',
        RENOVATE_DRY_RUN: dryRun,
        RENOVATE_SCHEDULES: '["30 21-23 * * 0","30 22 * * 1-6"]',
        RENOVATE_TIME_ZONE: 'Europe/Oslo',
    });
    expect(result.output).not.toContain(fakeToken);
    expect(result.output).not.toContain('BEGIN');
    const latest = await pool.query('SELECT * FROM runs WHERE pod_name = $1', [`renovate-e2e-${runCount}`]);
    const current = await pool.query('SELECT report_run_id, model, last_error FROM current_state');
    return { ...result, run: latest.rows[0], current: current.rows[0] };
}

test('token.mjs writes only the installation token, readable by the pod group', async () => {
    const file = join(dir, 'token');
    const result = await runJob('job/token.mjs', {
        RENOVATE_GITHUB_CLIENT_ID: fakeClientId,
        RENOVATE_GITHUB_PRIVATE_KEY: fakeKey,
        RENOVATE_TOKEN_FILE: file,
        GITHUB_API_URL: githubUrl,
    });
    expect(result.code).toBe(0);
    expect(readFileSync(file, 'utf8')).toBe(fakeToken);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o640);
    expect(result.output).not.toContain(fakeToken);
    expect(state.tokensCreated).toContain(42);
});

test('token.mjs logs a short reason, writes no file and exits 0 when the app is not on the owner account', async () => {
    const saved = state.installations;
    state.installations = [{ id: 1, account: { login: 'someone-else' } }];
    const file = join(dir, 'token-2');
    try {
        const result = await runJob('job/token.mjs', {
            RENOVATE_GITHUB_CLIENT_ID: fakeClientId,
            RENOVATE_GITHUB_PRIVATE_KEY: fakeKey,
            RENOVATE_TOKEN_FILE: file,
            GITHUB_API_URL: githubUrl,
        });
        expect(result.code).toBe(0);
        expect(result.output.trim()).toBe('Could not create the token: The GitHub App is not installed for sondresjolyst.');
        expect(existsSync(file)).toBe(false);
        expect(readdirSync(dir).filter((name) => name.startsWith('token-2'))).toEqual([]);
    } finally {
        state.installations = saved;
    }
});

test('token.mjs exits 0 with a short reason when the key cannot be read', async () => {
    const file = join(dir, 'token-3');
    const result = await runJob('job/token.mjs', {
        RENOVATE_GITHUB_CLIENT_ID: fakeClientId,
        RENOVATE_GITHUB_PRIVATE_KEY: 'not-a-key-SECRET',
        RENOVATE_TOKEN_FILE: file,
        GITHUB_API_URL: githubUrl,
    });
    expect(result.code).toBe(0);
    expect(result.output.trim()).toBe('Could not create the token: The GitHub App private key could not be read.');
    expect(result.output).not.toContain('SECRET');
    expect(existsSync(file)).toBe(false);
});

let currentRun: string;

test('a successful run is recorded and becomes the current report, without asking GitHub', async () => {
    const before = state.requests.length;
    const result = await ingest({ exitCode: '0\n', report });
    expect(result.code).toBe(0);
    expect(result.run).toMatchObject({ dry_run: false, exit_code: 0, conclusion: 'success', report_error: null });
    expect(result.run.report).not.toBeNull();
    expect(result.current.report_run_id).toBe(result.run.id);
    expect(state.requests.length).toBe(before);
    currentRun = result.run.id;
});

for (const code of [78, 124, 137]) {
    test(`exit code ${code} from the Renovate container is recorded as a failure and keeps the current report`, async () => {
        const result = await ingest({ exitCode: `${code}\n` });
        expect(result.code).toBe(code);
        expect(result.run).toMatchObject({ exit_code: code, conclusion: 'failure', report: null, report_error: 'The run wrote no report.' });
        expect(result.current.report_run_id).toBe(currentRun);
    });
}

test("a failed run exits with Renovate's exit code and keeps the current report", async () => {
    const result = await ingest({ exitCode: '3\n', report });
    expect(result.code).toBe(3);
    expect(result.run).toMatchObject({ exit_code: 3, conclusion: 'failure' });
    expect(result.current.report_run_id).toBe(currentRun);
});

test('a run with no exit code counts as failed and exits 1', async () => {
    const result = await ingest({ report });
    expect(result.code).toBe(1);
    expect(result.run).toMatchObject({ exit_code: null, conclusion: 'failure' });
    expect(result.current.report_run_id).toBe(currentRun);
});

test('an invalid report is recorded with its error and never becomes current', async () => {
    const result = await ingest({ exitCode: '0', report: JSON.stringify({ problems: [], repositories: { 'a/b': { status: 3 } } }) });
    expect(result.code).toBe(1);
    expect(result.run).toMatchObject({
        exit_code: 0,
        conclusion: 'failure',
        report: null,
        report_error: 'The report has an unexpected format at repositories.a/b.status.',
    });
    expect(result.current.report_run_id).toBe(currentRun);
    expect(result.current.last_error).toBeNull();
});

test('a dry run is stored but never becomes current', async () => {
    const result = await ingest({ exitCode: '0', report }, 'full');
    expect(result.code).toBe(0);
    expect(result.run).toMatchObject({ dry_run: true, conclusion: 'success', exit_code: 0 });
    expect(result.run.report).not.toBeNull();
    expect(result.current.report_run_id).toBe(currentRun);
});

test('the refresh job builds the model from the current report and the open PRs', async () => {
    const result = await runJob('job/refresh.mjs', {
        DATABASE_URL: databaseUrl ?? '',
        GITHUB_APP_ID: fakeAppId,
        GITHUB_PRIVATE_KEY: fakeKey,
        GITHUB_API_URL: githubUrl,
    });
    expect(result.code).toBe(0);
    const current = (await pool.query('SELECT report_run_id, model FROM current_state')).rows[0];
    expect(current.report_run_id).toBe(currentRun);
    expect(current.model.counts.needsApproval + current.model.counts.otherPrs).toBe(2);
});
