import { describe, expect, it } from 'vitest';
import { readGrafana, runLogsUrl } from './grafana';

const env = { GRAFANA_URL: 'https://grafana.example.test/', GRAFANA_LOKI_DATASOURCE_UID: 'loki-uid_1', RENOVATE_LOG_NAMESPACE: 'renovate' };

describe('readGrafana', () => {
    it('reads the settings and drops a trailing slash', () => {
        expect(readGrafana(env)).toEqual({ url: 'https://grafana.example.test', datasourceUid: 'loki-uid_1', namespace: 'renovate' });
    });

    it('keeps a sub path', () => {
        expect(readGrafana({ ...env, GRAFANA_URL: 'https://example.test/grafana/' })?.url).toBe('https://example.test/grafana');
    });

    it.each([
        ['GRAFANA_URL unset', { GRAFANA_URL: undefined }],
        ['GRAFANA_URL empty', { GRAFANA_URL: '' }],
        ['no data source', { GRAFANA_LOKI_DATASOURCE_UID: '' }],
        ['no namespace', { RENOVATE_LOG_NAMESPACE: undefined }],
        ['a namespace that could break the query', { RENOVATE_LOG_NAMESPACE: 'a"}' }],
        ['a script address', { GRAFANA_URL: 'javascript:alert(1)' }],
        ['an address with a password', { GRAFANA_URL: 'https://u:p@grafana.example.test' }],
        ['an address that does not parse', { GRAFANA_URL: 'not a url' }],
    ])('gives no config with %s', (_name, overrides) => {
        expect(readGrafana({ ...env, ...overrides })).toBeNull();
    });
});

describe('runLogsUrl', () => {
    const config = readGrafana(env)!;

    it('links to Explore with the Loki query for the pod over the run, with two minutes either side', () => {
        const link = runLogsUrl(config, 'renovate-29000000-abcde', '2026-11-01T20:30:00Z', '2026-11-01T20:41:00Z')!;
        const url = new URL(link);
        expect(url.origin + url.pathname).toBe('https://grafana.example.test/explore');
        const panes = JSON.parse(url.searchParams.get('panes')!);
        const pane = Object.values(panes)[0] as { datasource: string; queries: Array<{ expr: string; datasource: { type: string; uid: string } }>; range: { from: string; to: string } };
        expect(pane.datasource).toBe('loki-uid_1');
        expect(pane.queries[0].expr).toBe('{namespace="renovate", pod="renovate-29000000-abcde"}');
        expect(pane.queries[0].datasource).toEqual({ type: 'loki', uid: 'loki-uid_1' });
        expect(pane.range).toEqual({
            from: String(Date.parse('2026-11-01T20:28:00Z')),
            to: String(Date.parse('2026-11-01T20:43:00Z')),
        });
    });

    it('gives no link for a pod name that is not a Kubernetes name', () => {
        expect(runLogsUrl(config, 'x", pod=~".*', '2026-11-01T20:30:00Z', '2026-11-01T20:41:00Z')).toBeNull();
    });
});
