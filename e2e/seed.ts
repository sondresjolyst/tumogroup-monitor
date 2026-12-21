import { Pool } from 'pg';
import { applySchema, recordRun, saveSuccess, type NewRun } from '@/lib/db/store';
import { buildModel } from '@/lib/model/build';
import fixture from '@/lib/model/fixtures/report.json';
import { sanitizeModel } from '@/lib/model/sanitize';
import type { RenovatePr } from '@/lib/model/types';
import { parseReport } from '@/lib/report/schema';
import { lastEndedSunday, readSchedule } from '@/lib/schedule';

// The rows stay in the same sections on any day, because they are built for one fixed time.
const MODEL_TIME = new Date('2026-11-02T17:00:00Z');
const HOUR_MS = 60 * 60 * 1000;

const AUTOMERGE = '**Automerge**: Enabled.';
const MANUAL = '**Automerge**: Disabled by config.';

const pr = (repo: string, number: number, branch: string, title: string, body: string, checks: RenovatePr['checks'], url: string | null = null): RenovatePr => ({
    repo,
    number,
    title,
    url: url ?? `https://github.com/${repo}/pull/${number}`,
    branch,
    createdAt: '2026-10-28T06:00:00Z',
    body,
    checks,
    labels: [],
});

const prs = [
    pr('example-org/app-one', 41, 'renovate/vite-9.x', 'chore(deps): update vite to v9', MANUAL, 'failing'),
    pr('example-org/app-two', 42, 'renovate/github-actions', 'chore(deps): update actions/checkout to v7.0.2', MANUAL, 'passing'),
    pr('example-org/app-two', 43, 'renovate/nuget-dependencies', '<img src=x onerror=alert(1)> update nuget group', AUTOMERGE, 'pending'),
    pr('example-org/app-one', 44, 'renovate/python-3.x', 'A PR with no address', AUTOMERGE, 'none', ''),
];

const at = (ms: number) => new Date(ms);
const run = (startMs: number, minutes: number, overrides: Partial<NewRun>): NewRun => ({
    podName: 'renovate-seed',
    dryRun: false,
    startedAt: at(startMs),
    finishedAt: at(startMs + minutes * 60_000),
    exitCode: 0,
    conclusion: 'success',
    report: null,
    reportError: null,
    ...overrides,
});

async function main() {
    // The same schedule as the page, so the seeded runs fall on the right side of the last Sunday.
    const seedTime = Date.now();
    const schedule = readSchedule(process.env, new Date(seedTime));
    const sunday = lastEndedSunday(schedule, new Date(seedTime));
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    try {
        await applySchema(pool);
        // A real run two days before the last Sunday holds the current report.
        const current = await recordRun(pool, run(sunday.start.getTime() - 48 * HOUR_MS, 11, { podName: 'renovate-29000001-older', report: fixture }), true);
        // The only real run on that Sunday failed, so the page must warn.
        await recordRun(pool, run(sunday.start.getTime() + 21.5 * HOUR_MS, 4, { podName: 'renovate-29000002-sunday', exitCode: 1, conclusion: 'failure' }), false);
        await recordRun(pool, run(seedTime - HOUR_MS, 6, { podName: 'renovate-manual-dry', dryRun: true, report: fixture }), false);
        const model = sanitizeModel(buildModel(parseReport(fixture), prs, MODEL_TIME));
        // The last refresh was 33 hours ago on the real clock, so the page must warn that the data is old.
        if (!current || !(await saveSuccess(pool, model, current, at(seedTime - 33 * HOUR_MS)))) throw new Error('The model was not saved.');
    } finally {
        await pool.end();
    }
}

main().catch(() => {
    console.error('Could not seed the database.');
    process.exitCode = 1;
});
