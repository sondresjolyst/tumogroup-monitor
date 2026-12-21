/** Where the logs of a Renovate pod can be read. */
export interface GrafanaConfig {
    url: string;
    datasourceUid: string;
    namespace: string;
}

/** Kubernetes names, so the values are safe inside a LogQL string. */
const NAME = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/;
const DATASOURCE_UID = /^[A-Za-z0-9_-]{1,40}$/;
/** Logs reach Loki a little after they are written, and the pod logs a little before and after Renovate. */
const PADDING_MS = 2 * 60 * 1000;

export const isKubernetesName = (value: string) => NAME.test(value);

/** Null when GRAFANA_URL is unset, or when the other settings a link needs are missing or invalid. */
export function readGrafana(env: Record<string, string | undefined>): GrafanaConfig | null {
    const raw = env.GRAFANA_URL?.trim();
    const datasourceUid = env.GRAFANA_LOKI_DATASOURCE_UID?.trim() ?? '';
    const namespace = env.RENOVATE_LOG_NAMESPACE?.trim() ?? '';
    if (!raw || !DATASOURCE_UID.test(datasourceUid) || !isKubernetesName(namespace)) return null;
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return null;
    }
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return null;
    return { url: `${url.origin}${url.pathname.replace(/\/+$/, '')}`, datasourceUid, namespace };
}

/** A Grafana Explore link to the Loki logs of one pod over the time the run took. */
export function runLogsUrl(config: GrafanaConfig, podName: string, startedAt: string, finishedAt: string): string | null {
    const from = new Date(startedAt).getTime();
    const to = new Date(finishedAt).getTime();
    if (!isKubernetesName(podName) || !Number.isFinite(from) || !Number.isFinite(to)) return null;
    const datasource = { type: 'loki', uid: config.datasourceUid };
    const panes = {
        run: {
            datasource: config.datasourceUid,
            queries: [{ refId: 'A', expr: `{namespace="${config.namespace}", pod="${podName}"}`, queryType: 'range', datasource }],
            range: { from: String(from - PADDING_MS), to: String(Math.max(from, to) + PADDING_MS) },
        },
    };
    return `${config.url}/explore?schemaVersion=1&orgId=1&panes=${encodeURIComponent(JSON.stringify(panes))}`;
}
