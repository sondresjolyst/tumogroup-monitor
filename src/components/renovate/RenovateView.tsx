import { Alert } from '@sjolystinnovation/app-kit/ui';
import type { LatestState } from '@/lib/db/store';
import type { GrafanaConfig } from '@/lib/grafana';
import { withExpectedPr } from '@/lib/model/build';
import type { RenovateRun } from '@/lib/model/types';
import type { Schedule } from '@/lib/schedule';
import { Board } from './Board';
import { Header } from './Header';
import { RunHistory } from './RunHistory';
import { Summary } from './Summary';
import { Warnings } from './Warnings';

/** The page settings, or why they could not be read. */
export type PageConfig = { schedule: Schedule; grafana: GrafanaConfig | null } | { error: string };

export interface RenovateViewProps {
    config: PageConfig;
    /** Null when the database could not be read, which differs from a database with no data yet. */
    state: LatestState | null;
    runs: RenovateRun[];
    now: Date;
}

const pageClass = 'mx-auto flex max-w-6xl flex-col gap-6 px-4 py-5';
const mainClass = 'flex flex-col gap-6';

function Failure({ children }: { children: string }) {
    return (
        <div className={pageClass}>
            <Header latestRun={null} lastRefresh={null} />
            <main>
                <Alert variant="error" role="alert">
                    {children}
                </Alert>
            </main>
        </div>
    );
}

export function RenovateView({ config, state, runs, now }: RenovateViewProps) {
    if ('error' in config) return <Failure>{`The Renovate schedule setting is wrong. ${config.error}.`}</Failure>;
    if (!state) return <Failure>The page cannot read the database.</Failure>;
    const { schedule, grafana } = config;
    const model = state.model;
    return (
        <div className={pageClass}>
            <Header latestRun={runs.find((run) => !run.dryRun) ?? null} lastRefresh={state.lastSuccessAt} />
            <main className={mainClass}>
                <Warnings state={state} runs={runs} schedule={schedule} now={now} />
                {model ? (
                    <>
                        <Summary counts={model.counts} />
                        <Board
                            rows={{
                                needsApproval: model.needsApproval,
                                cooldown: withExpectedPr(model.cooldown, schedule, now),
                                waiting: withExpectedPr(model.waiting, schedule, now),
                                otherPrs: model.otherPrs,
                                problems: model.problems,
                            }}
                            now={now.getTime()}
                        />
                        <RunHistory runs={runs} schedule={schedule} grafana={grafana} />
                    </>
                ) : (
                    <>
                        <p className="text-sm">
                            {state.modelOutdated ? 'Waiting for the next refresh.' : 'No data yet. No Renovate run has stored a report.'}
                        </p>
                        {runs.length > 0 && <RunHistory runs={runs} schedule={schedule} grafana={grafana} />}
                    </>
                )}
            </main>
        </div>
    );
}
