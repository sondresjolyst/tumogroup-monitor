import type { LatestState } from '@/lib/db/store';
import { MODEL_VERSION, type PageModel, type PrRow, type ProblemRow, type RenovateRun, type UpdateRow } from '@/lib/model/types';

export const NOW = new Date('2026-11-02T17:00:00Z');

export const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 60 * 60 * 1000);

export const pr = (overrides: Partial<PrRow> = {}): PrRow => ({
    repo: 'example-org/app-one',
    number: 11,
    title: 'Update vite to v9',
    url: 'https://github.com/example-org/app-one/pull/11',
    branch: 'renovate/vite-9.x',
    createdAt: '2026-10-30T17:00:00Z',
    checks: 'passing',
    tags: [],
    sourceUrl: 'https://github.com/example-vendor/vite',
    ...overrides,
});

export const update = (overrides: Partial<UpdateRow> = {}): UpdateRow => ({
    repo: 'example-org/app-one',
    branch: 'renovate/typescript-7.x',
    dep: 'typescript',
    newVersion: '7.1.0',
    updateType: 'minor',
    sourceUrl: 'https://github.com/example-vendor/typescript',
    dashboardIssue: 12,
    tags: [],
    releaseTimestamp: '2026-10-30T17:00:00Z',
    cooldownEnd: '2026-11-06T17:00:00Z',
    daysLeft: 4,
    expectedPr: '2026-11-08T02:15:00.000Z',
    ...overrides,
});

export const problem = (overrides: Partial<ProblemRow> = {}): ProblemRow => ({
    kind: 'deprecated',
    repo: 'example-org/app-one',
    subject: 'uuidv4',
    message: 'Use the uuid package.',
    ...overrides,
});

export const renovateRun = (overrides: Partial<RenovateRun> = {}): RenovateRun => ({
    id: 'run-501',
    podName: 'renovate-29000000-abcde',
    dryRun: false,
    startedAt: '2026-11-02T02:20:00Z',
    finishedAt: '2026-11-02T02:25:30Z',
    exitCode: 0,
    conclusion: 'success',
    reportError: null,
    ...overrides,
});

export const model = (overrides: Partial<PageModel> = {}): PageModel => ({
    modelVersion: MODEL_VERSION,
    counts: { needsApproval: 0, cooldown: 0, waiting: 0, otherPrs: 0, noReleaseDate: 0, problems: 0 },
    needsApproval: [],
    cooldown: [],
    waiting: [],
    otherPrs: [],
    problems: [],
    ...overrides,
});

export const state = (overrides: Partial<LatestState> = {}): LatestState => ({
    model: model(),
    modelOutdated: false,
    reportRunId: null,
    lastSuccessAt: hoursAgo(1),
    lastError: null,
    lastErrorAt: null,
    ...overrides,
});
