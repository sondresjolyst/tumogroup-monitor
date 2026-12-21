import { describe, expect, it } from 'vitest';
import fixture from './fixtures/report.json';
import { parseReport } from '../report/schema';
import { TEST_SCHEDULE } from '../test-schedule';
import { buildModel, failureReason, runRows, scheduleWarnings, withExpectedPr } from './build';
import { MODEL_VERSION, type RenovatePr, type RenovateRun } from './types';

const report = parseReport(fixture);
const now = new Date('2026-11-02T17:00:00Z');
const NEXT_SUNDAY = '2026-11-08T02:15:00.000Z';
const SUNDAY_AFTER = '2026-11-15T02:15:00.000Z';

const run = (overrides: Partial<RenovateRun> = {}): RenovateRun => ({
    id: 'run-1',
    podName: 'renovate-1',
    dryRun: false,
    startedAt: '2026-11-01T02:20:00Z',
    finishedAt: '2026-11-01T02:25:00Z',
    exitCode: 0,
    conclusion: 'success',
    reportError: null,
    ...overrides,
});

const pr = (overrides: Partial<RenovatePr> = {}): RenovatePr => ({
    repo: 'example-org/app-two',
    number: 1,
    title: 'chore(deps): update actions/checkout action to v7.0.2',
    url: 'https://github.com/example-org/app-two/pull/1',
    branch: 'renovate/github-actions',
    createdAt: '2026-10-30T06:00:00Z',
    body: '',
    checks: 'passing',
    labels: [],
    ...overrides,
});

const AUTOMERGE_BODY = 'Schedule text\n\n\u{1F6A6} **Automerge**: Enabled.\n\n♻ **Rebasing**: Whenever PR becomes conflicted';
const MANUAL_BODY = '\u{1F6A6} **Automerge**: Disabled by config. Please merge this manually once you are satisfied.';

const OLD_RUN = run({ id: 'run-9', startedAt: '2026-10-30T02:20:00Z', finishedAt: '2026-10-30T02:25:00Z' });

const build = (prs: RenovatePr[] = []) => {
    const model = buildModel(report, prs, now);
    return { ...model, cooldown: withExpectedPr(model.cooldown, TEST_SCHEDULE, now), waiting: withExpectedPr(model.waiting, TEST_SCHEDULE, now) };
};
const warnings = (runs: RenovateRun[]) => scheduleWarnings(runs, TEST_SCHEDULE, now);
const row = <T extends { dep: string; repo: string }>(rows: T[], repo: string, dep: string) =>
    rows.find((candidate) => candidate.repo === `example-org/${repo}` && candidate.dep === dep);

describe('buildModel updates', () => {
    it('update with open PR on its branch appears only as a PR row', () => {
        const model = build([pr()]);
        expect(model.needsApproval.map((r) => r.number)).toEqual([1]);
        expect(row(model.cooldown, 'app-two', 'actions/checkout')).toBeUndefined();
        expect(row(model.waiting, 'app-two', 'actions/checkout')).toBeUndefined();
        expect(row(build().waiting, 'app-two', 'actions/checkout')).toBeDefined();
    });

    it('pendingChecks with releaseTimestamp goes to cooldown, with daysLeft and expectedPr', () => {
        const apex = row(build().cooldown, 'app-one', 'apexcharts');
        expect(apex?.newVersion).toBe('8.6.0');
        expect(apex?.cooldownEnd).toBe('2026-11-05T13:13:22.526Z');
        expect(apex?.daysLeft).toBeCloseTo(2.84, 2);
        expect(apex?.expectedPr).toBe(NEXT_SUNDAY);
        expect(apex?.tags).toEqual([]);
    });

    it('finished cooldown goes to waiting', () => {
        const model = build();
        const flux = row(model.waiting, 'app-one', 'fluxcd/flux2');
        expect(flux?.expectedPr).toBe(NEXT_SUNDAY);
        expect(flux?.daysLeft).toBeNull();
        expect(row(model.cooldown, 'app-one', 'fluxcd/flux2')).toBeUndefined();
    });

    it('no releaseTimestamp goes to waiting with tag "No release date" and next Sunday as expectedPr', () => {
        const python = row(build().waiting, 'app-one', 'python');
        expect(python?.tags).toEqual(['No release date']);
        expect(python?.releaseTimestamp).toBeNull();
        expect(python?.cooldownEnd).toBeNull();
        expect(python?.expectedPr).toBe(NEXT_SUNDAY);
    });

    it('pin updates go to waiting with no countdown', () => {
        const rxjs = row(build().waiting, 'app-one', 'rxjs');
        expect(rxjs?.updateType).toBe('pin');
        expect(rxjs?.daysLeft).toBeNull();
        expect(rxjs?.cooldownEnd).toBeNull();
        expect(rxjs?.tags).toEqual([]);
        expect(rxjs?.expectedPr).toBe(NEXT_SUNDAY);
    });

    it('major update carries tag "Major" in cooldown and waiting', () => {
        const model = build();
        expect(row(model.cooldown, 'app-one', 'typescript')?.tags).toEqual(['Major']);
        expect(row(model.waiting, 'app-one', 'vite')?.tags).toEqual(['Major']);
    });

    it('same repo, branch, dep and new value in 2 package files gives 1 row', () => {
        const lodash = build().waiting.filter((r) => r.dep === 'lodash');
        expect(lodash).toHaveLength(1);
    });

    it('group rule: a pending row expects the first Sunday after its own cooldown end, and a ready row in the same branch the next Sunday', () => {
        const model = build();
        const vitest = row(model.cooldown, 'app-two', 'vitest');
        expect(vitest?.cooldownEnd).toBe('2026-11-08T08:00:00.000Z');
        expect(vitest?.expectedPr).toBe(SUNDAY_AFTER);
        expect(row(model.waiting, 'app-two', 'eslint')?.expectedPr).toBe(NEXT_SUNDAY);

        const npgsql = row(model.cooldown, 'app-two', 'Npgsql');
        const serilog = row(model.cooldown, 'app-two', 'Serilog');
        expect(npgsql?.cooldownEnd).toBe('2026-11-08T10:00:00.000Z');
        expect(serilog?.cooldownEnd).toBe('2026-11-06T10:00:00.000Z');
        expect(npgsql?.expectedPr).toBe(SUNDAY_AFTER);
        expect(serilog?.expectedPr).toBe(NEXT_SUNDAY);
    });

    it('no cooldown row expects its PR before its cooldown ends', () => {
        const rows = build().cooldown;
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.filter((update) => update.expectedPr < update.cooldownEnd!)).toEqual([]);
    });

    it('a lone update in cooldown past this Sunday expects the Sunday after its cooldown end', () => {
        const typescript = row(build().cooldown, 'app-one', 'typescript');
        expect(typescript?.cooldownEnd).toBe('2026-11-07T09:00:00.000Z');
        expect(typescript?.expectedPr).toBe(NEXT_SUNDAY);
    });

    it('sorts cooldown by cooldown end', () => {
        const ends = build().cooldown.map((r) => r.cooldownEnd);
        expect(ends).toEqual([...ends].sort());
    });
});

describe('buildModel branch results', () => {
    const OLD_UPDATE = { newVersion: '2.0.0', updateType: 'minor', releaseTimestamp: '2026-10-01T00:00:00Z', branchName: 'renovate/lib' };
    const branchReport = (result: string | undefined, updates: Record<string, unknown>[] = [OLD_UPDATE]) =>
        parseReport({
            repositories: {
                'example-org/app-nine': {
                    status: 'onboarded',
                    branches: [{ branchName: 'renovate/lib', result, upgrades: [] }],
                    packageFiles: { npm: [{ deps: [{ depName: 'example-lib', updates }] }] },
                },
            },
        });

    it.each(['pr-created', 'pr-edited', 'done', 'automerged', 'already-existed'])('a branch with result %s and no open PR is not waiting', (result) => {
        const model = buildModel(branchReport(result), [], now);
        expect(model.waiting).toEqual([]);
        expect(model.counts.waiting).toBe(0);
    });

    it.each(['not-scheduled', 'pending', 'not-allowed', undefined])('a branch with result %s and no open PR is waiting', (result) => {
        expect(buildModel(branchReport(result), [], now).waiting).toHaveLength(1);
    });

    it('a pending update on a branch that already has its PR stays in cooldown', () => {
        const pending = { ...OLD_UPDATE, releaseTimestamp: '2026-11-01T00:00:00Z', pendingChecks: true };
        const model = buildModel(branchReport('done', [pending]), [], now);
        expect(model.cooldown).toHaveLength(1);
        expect(model.waiting).toEqual([]);
    });
});

describe('buildModel pull requests', () => {
    it('PR body containing "**Automerge**: Enabled" goes to otherPrs', () => {
        const model = build([pr({ body: AUTOMERGE_BODY })]);
        expect(model.otherPrs.map((r) => r.number)).toEqual([1]);
        expect(model.needsApproval).toEqual([]);
    });

    it('PR body with no automerge line goes to needsApproval', () => {
        expect(build([pr({ body: '' })]).needsApproval).toHaveLength(1);
    });

    it('PR body saying automerge is disabled goes to needsApproval', () => {
        const model = build([pr({ body: MANUAL_BODY })]);
        expect(model.needsApproval).toHaveLength(1);
        expect(model.otherPrs).toEqual([]);
    });

    it('PR on a major branch carries tag "Major"', () => {
        const model = build([pr({ repo: 'example-org/app-one', branch: 'renovate/docker-node-26.x' })]);
        expect(model.needsApproval[0].tags).toEqual(['Major']);
    });

    it('PR whose branch holds a no-date update, or that has label "no-release-date", carries tag "No release date" in needsApproval', () => {
        const model = build([
            pr({ number: 1, repo: 'example-org/app-one', branch: 'renovate/java-version-25.x' }),
            pr({ number: 2, repo: 'example-org/app-three', branch: 'renovate/unknown', labels: ['no-release-date'] }),
            pr({ number: 3 }),
        ]);
        const tags = Object.fromEntries(model.needsApproval.map((r) => [r.number, r.tags]));
        expect(tags[1]).toEqual(['No release date']);
        expect(tags[2]).toEqual(['No release date']);
        expect(tags[3]).toEqual([]);
    });

    it('needsApproval sorts majors first, then failing checks, then oldest', () => {
        const model = build([
            pr({ number: 1, repo: 'example-org/app-three', branch: 'renovate/b', createdAt: '2026-10-25T06:00:00Z' }),
            pr({ number: 2, checks: 'failing', createdAt: '2026-10-30T06:00:00Z' }),
            pr({ number: 3, repo: 'example-org/app-one', branch: 'renovate/docker-node-26.x', createdAt: '2026-11-01T06:00:00Z' }),
            pr({ number: 4, repo: 'example-org/app-three', branch: 'renovate/a', createdAt: '2026-10-20T06:00:00Z' }),
        ]);
        expect(model.needsApproval.map((r) => r.number)).toEqual([3, 2, 4, 1]);
    });

    it('otherPrs sorts failing checks first', () => {
        const model = build([
            pr({ number: 1, body: AUTOMERGE_BODY, createdAt: '2026-10-20T06:00:00Z' }),
            pr({ number: 2, body: AUTOMERGE_BODY, checks: 'failing', createdAt: '2026-10-31T06:00:00Z' }),
            pr({ number: 3, body: AUTOMERGE_BODY, checks: 'pending', createdAt: '2026-10-25T06:00:00Z' }),
        ]);
        expect(model.otherPrs.map((r) => r.number)).toEqual([2, 1, 3]);
    });
});

describe('buildModel robustness', () => {
    it('release notes in the PR body cannot hide the config line', () => {
        const body = ['### Release notes', '', '**Automerge**: Enabled', '', '---', '', MANUAL_BODY, ''].join('\n');
        const model = build([pr({ body })]);
        expect(model.needsApproval).toHaveLength(1);
        expect(model.otherPrs).toEqual([]);
    });

    it('a PR takes the source of its update, for the release notes link', () => {
        const model = build([pr({ repo: 'example-org/app-one', branch: 'renovate/vite-9.x' })]);
        expect(model.needsApproval[0].sourceUrl).toBe('https://github.com/example-vendor/vite');
    });

    it('a group PR with several sources has no single source', () => {
        const model = build([pr({ branch: 'renovate/nuget-dependencies' })]);
        expect(model.needsApproval[0].sourceUrl).toBeNull();
    });

    it('a PR on a branch the report does not know has no source', () => {
        const model = build([pr({ branch: 'renovate/unknown' })]);
        expect(model.needsApproval[0].sourceUrl).toBeNull();
    });

    it('a group PR with one source keeps it', () => {
        const model = build([pr({ branch: 'renovate/npm-dependencies' })]);
        expect(model.needsApproval[0].sourceUrl).toBe('https://github.com/example-vendor/lodash');
    });

    it('an unclear or null body goes to needsApproval', () => {
        const model = build([pr({ number: 1, body: null }), pr({ number: 2, body: '**Automerge**: ' })]);
        expect(model.needsApproval.map((r) => r.number).sort()).toEqual([1, 2]);
    });

    it('updates with no branchName still list on their own', () => {
        const raw = structuredClone(fixture) as unknown as { repositories: Record<string, { packageFiles: { npm: { deps: { updates: Record<string, unknown>[] }[] }[] } }> };
        const deps = raw.repositories['example-org/app-one'].packageFiles.npm[0].deps;
        for (const dep of deps) for (const update of dep.updates) delete update.branchName;
        const model = buildModel(parseReport(raw), [], now);
        const cooldown = withExpectedPr(model.cooldown, TEST_SCHEDULE, now);
        expect(row(cooldown, 'app-one', 'apexcharts')?.expectedPr).toBe(NEXT_SUNDAY);
        expect(row(model.waiting, 'app-one', 'fluxcd/flux2')).toBeDefined();
        expect(row(cooldown, 'app-one', 'typescript')?.expectedPr).toBe(NEXT_SUNDAY);
    });

    it('an update inside the cooldown window without pendingChecks goes to waiting', () => {
        const raw = structuredClone(fixture) as unknown as { repositories: Record<string, { packageFiles: { npm: { deps: { depName: string; updates: Record<string, unknown>[] }[] }[] } }> };
        const apex = raw.repositories['example-org/app-one'].packageFiles.npm[0].deps.find((dep) => dep.depName === 'apexcharts');
        delete apex?.updates[0].pendingChecks;
        const model = buildModel(parseReport(raw), [], now);
        expect(row(model.waiting, 'app-one', 'apexcharts')?.daysLeft).toBeNull();
        expect(row(model.cooldown, 'app-one', 'apexcharts')).toBeUndefined();
    });

    it('an update with no updateType still lists', () => {
        const raw = structuredClone(fixture) as unknown as { repositories: Record<string, { packageFiles: { npm: { deps: { depName: string; updates: Record<string, unknown>[] }[] }[] } }> };
        const flux = raw.repositories['example-org/app-one'].packageFiles.npm[0].deps.find((dep) => dep.depName === 'fluxcd/flux2');
        delete flux?.updates[0].updateType;
        const model = buildModel(parseReport(raw), [], now);
        expect(row(model.waiting, 'app-one', 'fluxcd/flux2')?.updateType).toBe('unknown');
    });
});

describe('buildModel problems and counts', () => {
    it('problems include isAbandoned deps, deprecated deps, repo problems, and repos with status "disabled"', () => {
        const problems = build().problems;
        const kinds = (kind: string) => problems.filter((p) => p.kind === kind);
        expect(kinds('abandoned').map((p) => [p.repo, p.subject])).toEqual([['example-org/app-one', 'request']]);
        expect(kinds('deprecated').map((p) => [p.repo, p.subject])).toEqual([['example-org/app-one', 'uuidv4']]);
        expect(kinds('deprecated')[0].message).toContain('no longer supported');
        expect(kinds('repo').map((p) => [p.repo, p.message])).toEqual([
            ['example-org/app-three', 'Failed to look up dependency example-package'],
        ]);
        expect(kinds('disabled').map((p) => p.repo)).toEqual(['example-org/archived-tool']);
    });

    it('counts every open PR and waiting row with the "No release date" tag', () => {
        const tagged = { labels: ['no-release-date'] };
        const model = build([pr({ number: 1, ...tagged }), pr({ number: 2, body: AUTOMERGE_BODY, branch: 'renovate/other', ...tagged })]);
        const waiting = model.waiting.filter((r) => r.tags.includes('No release date')).length;
        expect(model.otherPrs[0].tags).toContain('No release date');
        expect(model.counts.noReleaseDate).toBe(waiting + 2);
        expect(model.cooldown.filter((r) => r.tags.includes('No release date'))).toEqual([]);
    });

    it('counts every section', () => {
        const model = build([pr(), pr({ number: 2, body: AUTOMERGE_BODY, branch: 'renovate/other' })]);
        expect(model.counts).toEqual({
            needsApproval: 1,
            cooldown: model.cooldown.length,
            waiting: model.waiting.length,
            otherPrs: 1,
            noReleaseDate: model.waiting.filter((r) => r.tags.includes('No release date')).length,
            problems: 4,
        });
    });
});

describe('schedule warnings', () => {
    const kinds = (runs: RenovateRun[]) => warnings(runs).map((w) => w.kind);
    const MONDAY_RUN = run({ id: 'run-2', startedAt: '2026-11-02T09:32:55Z', finishedAt: '2026-11-02T09:40:00Z' });

    it('warning when no run started on the last Oslo Sunday', () => {
        expect(kinds([OLD_RUN, MONDAY_RUN])).toEqual(['no-sunday-run']);
        expect(warnings([OLD_RUN, MONDAY_RUN])[0].message).toBe('No run started on Sunday 1 Nov 2026.');
    });

    it('warning when the run for a Sunday slot started after that Sunday ended', () => {
        expect(kinds([OLD_RUN, run({ startedAt: '2026-11-01T23:30:00Z', finishedAt: '2026-11-01T23:40:00Z' })])).toEqual(['late-sunday-run']);
    });

    it('a run after midnight counts for a slot by its start time, whatever started it', () => {
        // The last Sunday slot is 05:15 Oslo and the next slot is Monday 03:15, so 00:30 Monday belongs to Sunday.
        expect(kinds([OLD_RUN, run({ startedAt: '2026-11-01T23:30:00Z' })])).toEqual(['late-sunday-run']);
        // From the Monday slot on, a run belongs to Monday, so Sunday had no run.
        expect(kinds([OLD_RUN, run({ startedAt: '2026-11-02T02:20:00Z' })])).toEqual(['no-sunday-run']);
    });

    it('a run started by hand on Sunday counts, because it cannot be told apart from a planned one', () => {
        expect(kinds([OLD_RUN, run({ startedAt: '2026-11-01T12:00:00Z' })])).toEqual([]);
    });

    it('a dry run on Sunday does not count as the Sunday run', () => {
        expect(kinds([OLD_RUN, run({ dryRun: true })])).toEqual(['no-sunday-run']);
    });

    it('no warning without any runs', () => {
        expect(warnings([])).toEqual([]);
    });

    it('no warning when the run history does not reach back to the last Sunday', () => {
        expect(warnings([MONDAY_RUN])).toEqual([]);
    });

    it('no warning for a run 7h 17m late on a Monday', () => {
        expect(warnings([run(), MONDAY_RUN])).toEqual([]);
    });

    it('warns when the only run on the last Oslo Sunday failed', () => {
        expect(kinds([OLD_RUN, run({ conclusion: 'failure', exitCode: 1 })])).toEqual(['failed-sunday-run']);
        expect(warnings([OLD_RUN, run({ conclusion: 'failure' })])[0].message).toBe('No run succeeded on Sunday 1 Nov 2026.');
    });

    it('does not warn when one run on that Sunday succeeded after another failed', () => {
        expect(warnings([OLD_RUN, run({ id: 'run-2', conclusion: 'failure' }), run({ id: 'run-3', startedAt: '2026-11-01T03:20:00Z' })])).toEqual([]);
    });

    it('a successful dry run does not make up for a failed run', () => {
        expect(kinds([OLD_RUN, run({ id: 'run-2', conclusion: 'failure' }), run({ id: 'run-3', dryRun: true })])).toEqual(['failed-sunday-run']);
    });

    it('uses the time zone of the schedule for the day', () => {
        const utc = { ...TEST_SCHEDULE, timeZone: 'UTC' };
        // 23:30 UTC on Saturday is 00:30 Sunday in Oslo, but still Saturday in UTC.
        const saturdayUtc = run({ startedAt: '2026-10-31T23:30:00Z' });
        expect(scheduleWarnings([OLD_RUN, saturdayUtc], TEST_SCHEDULE, now)).toEqual([]);
        expect(scheduleWarnings([OLD_RUN, saturdayUtc], utc, now).map((w) => w.kind)).toEqual(['no-sunday-run']);
    });
});

describe('runRows', () => {
    it('show planned slot, actual start, duration and conclusion, newest first', () => {
        expect(runRows([
            run(),
            run({ id: 'run-2', startedAt: '2026-11-02T09:32:55Z', finishedAt: '2026-11-02T09:36:10Z', conclusion: 'failure', exitCode: 1 }),
            run({ id: 'run-3', dryRun: true, startedAt: '2026-11-02T10:00:00Z', finishedAt: '2026-11-02T10:01:00Z', conclusion: 'failure', reportError: 'bad' }),
        ], TEST_SCHEDULE)).toEqual([
            { id: 'run-3', podName: 'renovate-1', dryRun: true, plannedSlot: null, startedAt: '2026-11-02T10:00:00.000Z', finishedAt: '2026-11-02T10:01:00.000Z', durationMs: 60000, conclusion: 'failure', reason: 'The report was not used. bad' },
            { id: 'run-2', podName: 'renovate-1', dryRun: false, plannedSlot: null, startedAt: '2026-11-02T09:32:55.000Z', finishedAt: '2026-11-02T09:36:10.000Z', durationMs: 195000, conclusion: 'failure', reason: 'Renovate exited with code 1.' },
            { id: 'run-1', podName: 'renovate-1', dryRun: false, plannedSlot: '2026-11-01T02:15:00.000Z', startedAt: '2026-11-01T02:20:00.000Z', finishedAt: '2026-11-01T02:25:00.000Z', durationMs: 300000, conclusion: 'success', reason: null },
        ]);
    });
});

describe('runRows slot windows', () => {
    const schedule = { crons: ['30 21-23 * * 0', '30 22 * * 1-6'], timeZone: 'Europe/Oslo' };
    const slotOf = (overrides: Partial<RenovateRun>) => runRows([run(overrides)], schedule)[0].plannedSlot;

    it('a dry run started Mon 21 Dec 21:08 Oslo has no planned slot', () => {
        expect(slotOf({ dryRun: true, startedAt: '2026-12-21T20:08:00Z', finishedAt: '2026-12-21T20:14:00Z' })).toBeNull();
    });

    it('a dry run is not planned even when it starts on a slot', () => {
        expect(slotOf({ dryRun: true, startedAt: '2026-12-21T21:31:00Z' })).toBeNull();
    });

    it('a real run started by hand outside any slot window has no planned slot', () => {
        expect(slotOf({ startedAt: '2026-12-21T14:00:00Z', finishedAt: '2026-12-21T14:10:00Z' })).toBeNull();
    });

    it('a real run up to 15 minutes after a slot belongs to it, and not a second later', () => {
        expect(slotOf({ startedAt: '2026-12-21T21:30:00Z' })).toBe('2026-12-21T21:30:00.000Z');
        expect(slotOf({ startedAt: '2026-12-21T21:45:00Z' })).toBe('2026-12-21T21:30:00.000Z');
        expect(slotOf({ startedAt: '2026-12-21T21:45:01Z' })).toBeNull();
    });
});

describe('failureReason', () => {
    it.each([
        [{ conclusion: 'success', exitCode: 0, reportError: null }, null],
        [{ conclusion: 'failure', exitCode: 124, reportError: 'The run wrote no report.' }, 'Renovate timed out.'],
        [{ conclusion: 'failure', exitCode: 78, reportError: 'The run wrote no report.' }, 'Could not create the Renovate token.'],
        [{ conclusion: 'failure', exitCode: 137, reportError: 'The run wrote no report.' }, 'Renovate was killed after the timeout or ran out of memory.'],
        [{ conclusion: 'failure', exitCode: 2, reportError: null }, 'Renovate exited with code 2.'],
        [{ conclusion: 'failure', exitCode: null, reportError: null }, 'The run left no exit code.'],
        [{ conclusion: 'failure', exitCode: 0, reportError: 'The report is not valid JSON.' }, 'The report was not used. The report is not valid JSON.'],
        [{ conclusion: 'failure', exitCode: 0, reportError: null }, 'The run left no valid start and finish time.'],
    ] as const)('%o reads as %j', (input, reason) => {
        expect(failureReason(input)).toBe(reason);
    });
});

describe('the stored model', () => {
    it('carries its version', () => {
        expect(buildModel(report, [], now).modelVersion).toBe(MODEL_VERSION);
    });

    it('holds no run history, warnings or expected times, because the page works those out', () => {
        const model = buildModel(report, [], now);
        expect(model).not.toHaveProperty('runs');
        expect(model).not.toHaveProperty('warnings');
        expect([...model.cooldown, ...model.waiting].filter((row) => 'expectedPr' in row)).toEqual([]);
    });
});

describe('withExpectedPr', () => {
    it('moves on with the clock, so an old model never shows a time in the past', () => {
        const stored = buildModel(report, [], now);
        const rows = withExpectedPr(stored.waiting, TEST_SCHEDULE, new Date('2026-11-09T12:00:00Z'));
        expect(new Set(rows.map((r) => r.expectedPr))).toEqual(new Set(['2026-11-15T02:15:00.000Z']));
    });
});

describe('buildModel digest updates and expected problems', () => {
    const digestReport = (dep: Record<string, unknown>, update: Record<string, unknown>) =>
        parseReport({
            problems: [],
            repositories: {
                'example-org/app-nine': {
                    status: 'onboarded',
                    problems: [],
                    branches: [],
                    packageFiles: {
                        dockerfile: [
                            {
                                deps: [
                                    {
                                        depName: 'example/base-image',
                                        ...dep,
                                        updates: [
                                            {
                                                updateType: 'pinDigest',
                                                newValue: '1.2.3',
                                                pendingChecks: true,
                                                branchName: 'renovate/base-image-1.x',
                                                ...update,
                                            },
                                        ],
                                    },
                                ],
                            },
                        ],
                    },
                },
            },
        });

    it('digest update with pending checks is aged by the dependency version timestamp', () => {
        const model = buildModel(
            digestReport({ currentVersionTimestamp: '2026-11-01T18:54:48.000Z' }, {}),
            [],
            now,
        );
        expect(model.cooldown).toHaveLength(1);
        expect(model.cooldown[0].cooldownEnd).toBe('2026-11-08T18:54:48.000Z');
        expect(model.cooldown[0].tags).toEqual([]);
        expect(model.waiting).toHaveLength(0);
    });

    it('digest update with pending checks and no date waits with the No release date tag', () => {
        const model = buildModel(digestReport({}, {}), [], now);
        expect(model.cooldown).toHaveLength(0);
        expect(model.waiting).toHaveLength(1);
        expect(model.waiting[0].tags).toEqual(['No release date']);
    });

    it('drops the expected releaseTimestamp problems and keeps the others', () => {
        const withProblems = parseReport({
            problems: [],
            repositories: {
                'example-org/app-nine': {
                    status: 'onboarded',
                    problems: [
                        { msg: 'Some release(s) did not have a releaseTimestamp (and so were not subject to minimumReleaseAge)' },
                        { msg: 'Something else broke' },
                    ],
                    branches: [],
                    packageFiles: { npm: [{ deps: [{ depName: 'example-package', updates: [] }] }] },
                },
            },
        });
        const model = buildModel(withProblems, [], now);
        expect(model.problems.map((problem) => problem.message)).toEqual(['Something else broke']);
        expect(model.counts.problems).toBe(1);
    });
});
