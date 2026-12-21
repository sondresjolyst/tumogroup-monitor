import { runLogsUrl, type GrafanaConfig } from '@/lib/grafana';
import { runRows } from '@/lib/model/build';
import type { RenovateRun } from '@/lib/model/types';
import type { Schedule } from '@/lib/schedule';
import { formatDuration, formatOslo, formatOsloTime } from './format';
import { Cell, EmptyText, ExternalLink, Row, Section, Table } from './ui';

const SHOWN_RUNS = 20;

export function RunHistory({ runs, schedule, grafana }: { runs: RenovateRun[]; schedule: Schedule; grafana: GrafanaConfig | null }) {
    const rows = runRows(runs, schedule).slice(0, SHOWN_RUNS);
    return (
        <Section id="runs" title="Run history" count={rows.length}>
            {rows.length === 0 ? (
                <EmptyText>No runs recorded.</EmptyText>
            ) : (
                <Table names={['Planned', 'Started', 'Late since', 'Duration', 'Conclusion', 'Kind']}>
                    {rows.map((row) => (
                        <Row key={row.id}>
                            <Cell label={row.plannedSlot ? 'Planned' : undefined} kind="time">
                                {row.plannedSlot ? formatOslo(row.plannedSlot) : 'Not planned'}
                            </Cell>
                            <Cell label="Started" kind="time">
                                {formatOslo(row.startedAt)}
                            </Cell>
                            <Cell label={row.plannedSlot ? 'Late since' : undefined} kind="time">
                                {row.plannedSlot &&
                                    `${formatOsloTime(row.plannedSlot)}, ${formatDuration(new Date(row.startedAt).getTime() - new Date(row.plannedSlot).getTime())}`}
                            </Cell>
                            <Cell label="Duration" kind="time">
                                {formatDuration(row.durationMs)}
                            </Cell>
                            <Cell label="Conclusion" labelHidden>
                                <ExternalLink href={grafana && runLogsUrl(grafana, row.podName, row.startedAt, row.finishedAt)}>{row.conclusion}</ExternalLink>
                                {row.reason && <span className="text-muted">. {row.reason}</span>}
                            </Cell>
                            <Cell label="Kind" labelHidden>
                                {row.dryRun ? 'Dry run' : 'Run'}
                            </Cell>
                        </Row>
                    ))}
                </Table>
            )}
        </Section>
    );
}
