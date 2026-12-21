/** Raise this when the shape of PageModel changes, so the page does not read a stored model of the old shape. */
export const MODEL_VERSION = 2;

export type ChecksState = 'failing' | 'pending' | 'passing' | 'none';

export type Tag = 'Major' | 'No release date';

export interface RenovatePr {
    repo: string;
    number: number;
    title: string;
    url: string;
    branch: string;
    createdAt: string;
    body: string | null;
    checks: ChecksState;
    labels: string[];
}

export type RunConclusion = 'success' | 'failure';

/** One Renovate run in the cluster, as the ingest job recorded it. The report itself is not read by the page. */
export interface RenovateRun {
    id: string;
    podName: string;
    dryRun: boolean;
    startedAt: string;
    finishedAt: string;
    exitCode: number | null;
    conclusion: RunConclusion;
    reportError: string | null;
}

export interface PrRow {
    repo: string;
    number: number;
    title: string;
    url: string;
    branch: string;
    createdAt: string;
    checks: ChecksState;
    tags: Tag[];
    sourceUrl: string | null;
}

export interface UpdateRow {
    repo: string;
    branch: string;
    dep: string;
    newVersion: string;
    updateType: string;
    sourceUrl: string | null;
    dashboardIssue: number | null;
    tags: Tag[];
    releaseTimestamp: string | null;
    cooldownEnd: string | null;
    daysLeft: number | null;
    /** Set by the page from the schedule, because the schedule is a page setting. */
    expectedPr: string;
}

/** An update row as the job stores it, before the page adds the expected PR time. */
export type StoredUpdateRow = Omit<UpdateRow, 'expectedPr'>;

export type ProblemKind = 'abandoned' | 'deprecated' | 'repo' | 'disabled' | 'report';

export interface ProblemRow {
    kind: ProblemKind;
    repo: string | null;
    subject: string | null;
    message: string;
}

export interface RunRow {
    id: string;
    podName: string;
    dryRun: boolean;
    plannedSlot: string | null;
    startedAt: string;
    finishedAt: string;
    durationMs: number;
    conclusion: RunConclusion;
    /** Why the run failed, null when it succeeded. */
    reason: string | null;
}

export type WarningKind = 'no-sunday-run' | 'late-sunday-run' | 'failed-sunday-run';

export interface Warning {
    kind: WarningKind;
    message: string;
}

export interface Counts {
    needsApproval: number;
    cooldown: number;
    waiting: number;
    otherPrs: number;
    noReleaseDate: number;
    problems: number;
}

export interface PageModel {
    modelVersion: number;
    counts: Counts;
    needsApproval: PrRow[];
    cooldown: StoredUpdateRow[];
    waiting: StoredUpdateRow[];
    otherPrs: PrRow[];
    problems: ProblemRow[];
}
