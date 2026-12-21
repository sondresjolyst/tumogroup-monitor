// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { RenovateView, type RenovateViewProps } from './RenovateView';
import type { UpdateRow } from '@/lib/model/types';
import { readGrafana } from '@/lib/grafana';
import { TEST_SCHEDULE } from '@/lib/test-schedule';
import { NOW, hoursAgo, model, pr, problem, renovateRun, state, update } from './test-state';

const SECTIONS = ['Needs your approval', 'In cooldown', 'Waiting for Sunday', 'Other open PRs', 'Problems', 'Run history'];

const show = (props: Partial<RenovateViewProps> = {}) =>
    render(<RenovateView config={{ schedule: TEST_SCHEDULE, grafana: null }} state={state()} runs={[]} now={NOW} {...props} />);

const grafana = readGrafana({ GRAFANA_URL: 'https://grafana.example.test', GRAFANA_LOKI_DATASOURCE_UID: 'loki', RENOVATE_LOG_NAMESPACE: 'renovate' });

const headings = () => screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.firstChild?.textContent);

const section = (name: string) => screen.getByRole('region', { name: new RegExp(`^${name}`) });

const hrefs = (scope: HTMLElement) => within(scope).queryAllByRole('link').map((link) => link.getAttribute('href'));

const headers = (scope: HTMLElement) => within(scope).getAllByRole('columnheader').map((cell) => cell.textContent);

const fullModel = () =>
    model({
        counts: { needsApproval: 2, cooldown: 2, waiting: 3, otherPrs: 1, noReleaseDate: 1, problems: 2 },
        needsApproval: [
            pr({ tags: ['Major'] }),
            pr({ repo: 'example-org/app-two', number: 22, title: 'Update lodash to v5', url: 'https://github.com/example-org/app-two/pull/22', sourceUrl: null, checks: 'failing' }),
        ],
        cooldown: [
            update({ tags: ['Major'] }),
            update({ repo: 'example-org/app-two', dep: 'eslint', newVersion: '10.0.1', branch: 'renovate/eslint', dashboardIssue: 7, cooldownEnd: '2026-11-07T17:00:00Z' }),
        ],
        waiting: [
            update({ dep: 'rxjs', newVersion: '7.8.2', branch: 'renovate/pin-dependencies', cooldownEnd: null, daysLeft: null, releaseTimestamp: null }),
            update({ dep: 'vitest', newVersion: '5.0.5', branch: 'renovate/pin-dependencies', cooldownEnd: null, daysLeft: null }),
            update({ repo: 'example-org/app-two', dep: 'node', newVersion: '26.1.0', branch: 'renovate/docker-node', tags: ['No release date'], cooldownEnd: null, daysLeft: null, dashboardIssue: 7 }),
        ],
        otherPrs: [pr({ repo: 'example-org/app-two', number: 33, title: 'Update Serilog to v4', url: 'https://github.com/example-org/app-two/pull/33', checks: 'pending' })],
        problems: [
            problem(),
            problem({ kind: 'repo', repo: 'example-org/app-two', subject: null, message: 'The lockfile cannot be read.' }),
        ],
    });

describe('RenovateView', () => {
    it.each([
        ['data', {}],
        ['no data yet', { state: state({ model: null, lastSuccessAt: null }) }],
        ['waiting for refresh', { state: state({ model: null, modelOutdated: true }) }],
        ['database failure', { state: null }],
    ] as [string, Partial<RenovateViewProps>][])('shows Sign out in the header with %s', (_name, props) => {
        show(props);
        expect(within(screen.getByRole('banner')).getByRole('button', { name: 'Sign out' })).toBeTruthy();
    });

    it('header shows last run, conclusion and last refresh in Oslo time', () => {
        show({
            state: state({ lastSuccessAt: new Date('2026-11-02T16:45:00Z') }),
            runs: [renovateRun()],
        });
        const banner = screen.getByRole('banner');
        expect(banner.textContent).toContain('Last run');
        expect(banner.textContent).toContain('Mon 2 Nov 03:20');
        expect(banner.textContent).toContain('success');
        expect(banner.textContent).toContain('Last refresh');
        expect(banner.textContent).toContain('Mon 2 Nov 17:45');
    });

    it('the header shows the latest real run, not a newer dry run', () => {
        const dryRun = renovateRun({ id: 'run-502', dryRun: true, startedAt: '2026-11-02T10:00:00Z', finishedAt: '2026-11-02T10:01:00Z', conclusion: 'failure' });
        show({ runs: [dryRun, renovateRun()] });
        const banner = screen.getByRole('banner').textContent;
        expect(banner).toContain('Mon 2 Nov 03:20, success');
        expect(banner).not.toContain('failure');
    });

    it('the header says none recorded when every run was a dry run', () => {
        show({ runs: [renovateRun({ dryRun: true })] });
        expect(screen.getByRole('banner').textContent).toContain('Last run none recorded');
    });

    it('run history lists every run and marks dry runs', () => {
        const dryRun = renovateRun({ id: 'run-502', dryRun: true, startedAt: '2026-11-02T10:00:00Z', finishedAt: '2026-11-02T10:01:00Z' });
        show({ runs: [dryRun, renovateRun(), renovateRun({ id: 'run-503', startedAt: '2026-11-01T02:20:00Z', finishedAt: '2026-11-01T02:30:00Z' })] });
        const rows = within(section('Run history')).getAllByRole('row').slice(1);
        expect(rows).toHaveLength(3);
        expect(rows[0].textContent).toContain('Dry run');
        expect(rows[1].textContent).not.toContain('Dry run');
        expect(rows[2].textContent).not.toContain('Dry run');
    });

    it('a run whose report was not used says why in run history and in a warning', () => {
        show({ runs: [renovateRun({ conclusion: 'failure', reportError: 'The report has an unexpected format at repositories.' })] });
        const row = within(section('Run history')).getAllByRole('row')[1];
        expect(row.textContent).toContain('failure. The report was not used. The report has an unexpected format at repositories.');
        expect(screen.getByRole('status').textContent).toBe(
            'The latest run, at Mon 2 Nov 03:20, failed. The report was not used. The report has an unexpected format at repositories.',
        );
    });

    it.each([
        [124, 'Renovate timed out.'],
        [78, 'Could not create the Renovate token.'],
        [137, 'Renovate was killed after the timeout or ran out of memory.'],
    ])('a run that exited with %i gives a readable reason', (exitCode, reason) => {
        show({ runs: [renovateRun({ conclusion: 'failure', exitCode, reportError: 'The run wrote no report.' })] });
        expect(within(section('Run history')).getAllByRole('row')[1].textContent).toContain(`failure. ${reason}`);
        expect(screen.getByRole('status').textContent).toBe(`The latest run, at Mon 2 Nov 03:20, failed. ${reason}`);
    });

    it('a dry run with a bad report gives no page warning', () => {
        show({ runs: [renovateRun({ dryRun: true, conclusion: 'failure', reportError: 'bad' })] });
        expect(screen.queryByRole('status')).toBeNull();
    });

    it('a schedule setting that is wrong fails closed with the reason, and shows no data', () => {
        show({ config: { error: 'RENOVATE_SCHEDULES is not set' }, state: state({ model: fullModel() }), runs: [renovateRun()] });
        expect(screen.getByRole('alert').textContent).toBe('The Renovate schedule setting is wrong. RENOVATE_SCHEDULES is not set.');
        expect(screen.queryAllByRole('heading', { level: 2 })).toEqual([]);
    });

    it('no model shows the empty state, not an empty list', () => {
        show({ state: state({ model: null, lastSuccessAt: null }) });
        expect(screen.getByText('No data yet. No Renovate run has stored a report.')).toBeTruthy();
        expect(screen.queryAllByRole('heading', { level: 2 })).toEqual([]);
        expect(screen.queryByText(/nothing/i)).toBeNull();
    });

    it('no model with a failure shows the failure too', () => {
        show({ state: state({ model: null, lastSuccessAt: null, lastError: 'The Renovate report has an unexpected format at repositories.', lastErrorAt: hoursAgo(1) }) });
        expect(screen.getByText('No data yet. No Renovate run has stored a report.')).toBeTruthy();
        expect(screen.getByRole('alert').textContent).toContain('The Renovate report has an unexpected format at repositories.');
    });

    it('a database failure says so, and does not read as no data', () => {
        show({ state: null });
        expect(screen.getByRole('alert').textContent).toBe('The page cannot read the database.');
        expect(screen.queryByText(/No data yet/)).toBeNull();
    });

    it('model with lastError shows the failure, the data age, and keeps all sections', () => {
        show({
            state: state({
                model: fullModel(),
                lastSuccessAt: hoursAgo(3),
                lastError: 'GitHub pull request search failed with status 500.',
                lastErrorAt: hoursAgo(1),
            }),
        });
        const warning = screen.getByRole('alert');
        expect(screen.queryByRole('status')).toBeNull();
        expect(warning.textContent).toContain('GitHub pull request search failed with status 500.');
        expect(warning.textContent).toContain('3 hours');
        expect(headings()).toEqual(SECTIONS);
        expect(screen.getByText('Update vite to v9')).toBeTruthy();
    });

    it('a stored model of an older version says it waits for the next refresh', () => {
        show({ state: state({ model: null, modelOutdated: true, lastSuccessAt: hoursAgo(0.5) }) });
        expect(screen.getByText('Waiting for the next refresh.')).toBeTruthy();
        expect(screen.queryByText(/No data yet/)).toBeNull();
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('a last success older than 1 hour shows a warning, because a dead job saves no failure', () => {
        const { unmount } = show({ state: state({ lastSuccessAt: hoursAgo(1.1) }) });
        expect(screen.getByRole('status').textContent).toBe('The data is 1 hour old. The refresh runs every 15 minutes, so the job may have stopped.');
        unmount();
        show({ state: state({ lastSuccessAt: hoursAgo(1) }) });
        expect(screen.queryByRole('status')).toBeNull();
    });

    it('a dead job warns with no usable model too', () => {
        show({ state: state({ model: null, modelOutdated: true, lastSuccessAt: hoursAgo(3) }) });
        expect(screen.getByRole('status').textContent).toContain('The data is 3 hours old.');
    });

    it('a report 31 hours old gives no warning when the refresh is recent', () => {
        const reportRun = renovateRun({ id: 'run-77', startedAt: hoursAgo(31).toISOString(), finishedAt: hoursAgo(31).toISOString() });
        show({ state: state({ reportRunId: 'run-77' }), runs: [reportRun] });
        expect(screen.queryByRole('status')).toBeNull();
    });

    it('an old report and a dead job each get a warning', () => {
        const oldRun = renovateRun({ id: 'run-77', startedAt: hoursAgo(33).toISOString(), finishedAt: hoursAgo(33).toISOString() });
        show({ state: state({ reportRunId: 'run-77', lastSuccessAt: hoursAgo(2) }), runs: [oldRun] });
        const texts = screen.getAllByRole('status').map((item) => item.textContent);
        expect(texts).toHaveLength(2);
        expect(texts[0]).toContain('The data is 2 hours old.');
        expect(texts[1]).toBe('The Renovate report is 33 hours old.');
    });

    it('a report older than 32 hours warns even when the refresh is recent', () => {
        const oldRun = renovateRun({ id: 'run-77', startedAt: hoursAgo(33).toISOString(), finishedAt: hoursAgo(33).toISOString() });
        const newRun = renovateRun({ id: 'run-78', startedAt: hoursAgo(2).toISOString(), finishedAt: hoursAgo(2).toISOString() });
        const { unmount } = show({ state: state({ reportRunId: 'run-77' }), runs: [newRun, oldRun] });
        expect(screen.getByRole('status').textContent).toContain('The Renovate report is 33 hours old.');
        unmount();
        show({ state: state({ reportRunId: 'run-78' }), runs: [newRun, oldRun] });
        expect(screen.queryByRole('status')).toBeNull();
    });

    it('warns from the runs and the schedule when no run started on the last Sunday', () => {
        const old = renovateRun({ id: 'run-1', startedAt: '2026-10-29T02:20:00Z', finishedAt: '2026-10-29T02:30:00Z' });
        show({ runs: [renovateRun({ id: 'run-2' }), old] });
        expect(screen.getByRole('status').textContent).toBe('No run started on Sunday 1 Nov 2026.');
    });

    it('a run on Sunday clears the warning, and the schedule decides which day a run belongs to', () => {
        const old = renovateRun({ id: 'run-1', startedAt: '2026-10-29T02:20:00Z', finishedAt: '2026-10-29T02:30:00Z' });
        const sunday = renovateRun({ id: 'run-2', startedAt: '2026-11-01T02:20:00Z', finishedAt: '2026-11-01T02:30:00Z' });
        const { unmount } = show({ runs: [sunday, old] });
        expect(screen.queryByRole('status')).toBeNull();
        unmount();
        show({ config: { schedule: { ...TEST_SCHEDULE, timeZone: 'America/Los_Angeles' }, grafana: null }, runs: [sunday, old] });
        expect(screen.getByRole('status').textContent).toBe('No run started on Sunday 1 Nov 2026.');
    });

    it('empty section says it has nothing waiting', () => {
        show();
        expect(headings()).toEqual(SECTIONS);
        expect(section('Needs your approval').textContent).toContain('Nothing needs your approval.');
        expect(section('In cooldown').textContent).toContain('Nothing is in cooldown.');
        expect(section('Waiting for Sunday').textContent).toContain('Nothing is waiting for Sunday.');
        expect(section('Other open PRs').textContent).toContain('No other open PRs.');
        expect(section('Problems').textContent).toContain('No problems.');
        expect(section('Run history').textContent).toContain('No runs recorded.');
    });

    it('summary shows every count', () => {
        show({ state: state({ model: fullModel() }) });
        const summary = screen.getByRole('list', { name: 'Summary' });
        const items = within(summary).getAllByRole('listitem').map((item) => item.textContent);
        expect(items).toEqual(['2Needs your approval', '2In cooldown', '3Waiting for Sunday', '1Other open PRs', '2Problems']);
        expect(screen.getByText('Of the open PRs and waiting updates, 1 has no release date.')).toBeTruthy();
    });

    it('each section shows its columns and GitHub links from the spec', () => {
        show({ state: state({ model: fullModel() }), runs: [renovateRun()] });

        const approval = section('Needs your approval');
        const firstPr = within(approval).getAllByRole('row')[1];
        expect(headers(approval)).toEqual(['Repo', 'Title', 'Age', 'Checks', 'Links']);
        expect(firstPr.textContent).toContain('Update vite to v9');
        expect(firstPr.textContent).toContain('3 days');
        expect(firstPr.textContent).toContain('Passing');
        expect(hrefs(firstPr)).toEqual([
            'https://github.com/example-org/app-one',
            'https://github.com/example-org/app-one/pull/11',
            'https://github.com/example-vendor/vite/releases',
        ]);
        expect(within(approval).getAllByRole('row')[2].textContent).toContain('Failing');

        const cooldown = section('In cooldown');
        expect(headers(cooldown)).toEqual(['Repo', 'Update', 'Cooldown', 'PR', 'Links']);
        const firstUpdate = within(cooldown).getAllByRole('row')[1];
        expect(firstUpdate.textContent).toContain('typescript to 7.1.0');
        expect(firstUpdate.textContent).toContain('4 days left');
        expect(within(firstUpdate).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('43');
        expect(hrefs(firstUpdate)).toEqual([
            'https://github.com/example-org/app-one',
            'https://github.com/example-vendor/typescript/releases',
            'https://github.com/example-org/app-one/issues/12',
        ]);

        const waiting = section('Waiting for Sunday');
        expect(hrefs(waiting)).toContain('https://github.com/example-org/app-two/issues/7');
        expect(waiting.textContent).toContain('rxjs to 7.8.2');

        const other = section('Other open PRs');
        expect(headers(other)).toEqual(['Repo', 'Title', 'Age', 'Checks', 'Links']);
        expect(hrefs(other)).toContain('https://github.com/example-org/app-two/pull/33');
        expect(other.textContent).toContain('Pending');

        const problems = section('Problems');
        expect(headers(problems)).toEqual(['Kind', 'Repo', 'Package', 'Details']);
        expect(problems.textContent).toContain('Deprecated');
        expect(problems.textContent).toContain('uuidv4');
        expect(problems.textContent).toContain('The lockfile cannot be read.');
        expect(hrefs(problems)).toContain('https://github.com/example-org/app-two');

        const history = section('Run history');
        expect(headers(history)).toEqual(['Planned', 'Started', 'Delay', 'Duration', 'Conclusion', 'Kind']);
        const runRow = within(history).getAllByRole('row')[1];
        expect(runRow.textContent).toContain('Mon 2 Nov 03:15');
        expect(runRow.textContent).toContain('Mon 2 Nov 03:20');
        expect(runRow.textContent).toContain('Delay 5 min');
        expect(runRow.textContent).toContain('5 min 30 s');
        expect(runRow.textContent).toContain('success');
        expect(hrefs(runRow)).toEqual([]);
    });

    it('with Grafana set, the conclusion links to the Loki logs of the pod over the run', () => {
        show({ config: { schedule: TEST_SCHEDULE, grafana }, runs: [renovateRun()] });
        const [href] = hrefs(within(section('Run history')).getAllByRole('row')[1]);
        const url = new URL(href ?? '');
        expect(url.origin + url.pathname).toBe('https://grafana.example.test/explore');
        expect(url.searchParams.get('panes')).toContain('{namespace=\\"renovate\\", pod=\\"renovate-29000000-abcde\\"}');
    });

    it('a dry run and a real run outside any slot window are not planned', () => {
        const schedule = { crons: ['30 21-23 * * 0', '30 22 * * 1-6'], timeZone: 'Europe/Oslo' };
        const now = new Date('2026-12-21T23:00:00Z');
        show({
            config: { schedule, grafana: null },
            now,
            runs: [
                renovateRun({ id: 'run-3', startedAt: '2026-12-21T21:40:00Z', finishedAt: '2026-12-21T21:50:00Z' }),
                renovateRun({ id: 'run-2', dryRun: true, startedAt: '2026-12-21T20:08:00Z', finishedAt: '2026-12-21T20:14:00Z' }),
                renovateRun({ id: 'run-1', startedAt: '2026-12-21T14:00:00Z', finishedAt: '2026-12-21T14:10:00Z' }),
            ],
        });
        const rows = within(section('Run history')).getAllByRole('row').slice(1);
        expect(rows[0].textContent).toContain('Planned Mon 21 Dec 22:30');
        expect(rows[0].textContent).toContain('Delay 10 min');
        expect(rows[1].textContent).toContain('Not planned');
        expect(rows[1].textContent).toContain('Mon 21 Dec 21:08');
        expect(rows[1].textContent).not.toContain('Delay');
        expect(rows[2].textContent).toContain('Not planned');
        expect(rows[2].textContent).not.toContain('Delay');
    });

    it('a run with no planned slot in the last 8 days says so', () => {
        show({ config: { schedule: { crons: ['0 3 1 1 *'], timeZone: 'UTC' }, grafana: null }, runs: [renovateRun()] });
        const row = within(section('Run history')).getAllByRole('row')[1];
        expect(row.textContent).toContain('Not planned');
    });

    it('a group PR with no single source says the notes are in the PR, and takes no link', () => {
        show({ state: state({ model: model({ needsApproval: [pr({ sourceUrl: null })] }) }) });
        const row = within(section('Needs your approval')).getAllByRole('row')[1];
        expect(row.textContent).toContain('Release notes in PR');
        expect(hrefs(row)).toHaveLength(2);
    });

    it('a source that is not on GitHub links to the source itself', () => {
        show({ state: state({ model: model({ needsApproval: [pr({ sourceUrl: 'https://gitlab.example/group/tool' })] }) }) });
        expect(hrefs(section('Needs your approval'))).toContain('https://gitlab.example/group/tool');
    });

    it('expected PR times carry the label "Expected"', () => {
        show({ state: state({ model: fullModel() }) });
        expect(within(section('In cooldown')).getAllByRole('row')[1].textContent).toContain('Expected Sun 8 Nov 03:15');
        const groups = section('Waiting for Sunday').querySelectorAll('details details > summary');
        expect(groups[0].textContent).toContain('Expected Sun 8 Nov 03:15');
    });

    it('an empty URL means no link, never href=""', () => {
        const { container } = show({
            state: state({
                model: model({
                    needsApproval: [pr({ url: '', sourceUrl: '' })],
                    cooldown: [update({ sourceUrl: '', dashboardIssue: null })],
                    otherPrs: [pr({ url: '', sourceUrl: null, repo: 'not a repo' })],
                }),
            }),
        });
        expect(container.querySelectorAll('a[href=""]')).toHaveLength(0);
        expect(container.querySelectorAll('a:not([href])')).toHaveLength(0);
        expect(within(section('Other open PRs')).getByText('PR #11')).toBeTruthy();
        expect(hrefs(section('Other open PRs'))).toEqual([]);
    });

    it('a link that is not http or https is not rendered as a link', () => {
        const { container } = show({ state: state({ model: model({ needsApproval: [pr({ url: 'javascript:alert(1)', sourceUrl: 'javascript:alert(2)' })] }) }) });
        expect(container.innerHTML).not.toContain('javascript:');
    });

    it('a PR title with markup renders as text', () => {
        const { container } = show({ state: state({ model: model({ needsApproval: [pr({ title: '<img src=x onerror=alert(1)>' })] }) }) });
        expect(container.querySelector('img')).toBeNull();
        expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeTruthy();
    });

    it('tags show only the tag, with no warning text', () => {
        show({ state: state({ model: model({ waiting: [update({ tags: ['Major', 'No release date'] })] }) }) });
        const row = section('Waiting for Sunday').querySelector('details details tbody tr');
        expect(row?.textContent).toContain('Major');
        expect(row?.textContent).toContain('No release date');
        expect(section('Waiting for Sunday').textContent).not.toMatch(/hours old|check the release|manually/i);
    });

    it('long text is shortened on the row, with the whole text in details', () => {
        const long = `Replace this package. ${'The old API is gone. '.repeat(20)}End of text.`;
        show({ state: state({ model: model({ problems: [problem({ message: long })] }) }) });
        const details = section('Problems').querySelector('td details');
        expect(details).not.toBeNull();
        const summary = details?.querySelector('summary')?.textContent ?? '';
        expect(summary.length).toBeLessThan(130);
        expect(summary.startsWith('Replace this package.')).toBe(true);
        expect(details?.textContent).toContain('End of text.');
        expect(details?.hasAttribute('open')).toBe(false);
    });

    it('short text stays on the row with no details', () => {
        show({ state: state({ model: model({ problems: [problem()] }) }) });
        expect(section('Problems').querySelector('td details')).toBeNull();
    });

    it('every summary on the page is a plain toggle with no links in it', () => {
        const { container } = show({
            state: state({
                model: model({
                    ...fullModel(),
                    cooldown: [update(), update({ repo: 'example-org/app-two' })],
                    problems: [problem({ message: 'Long text. '.repeat(30) })],
                }),
            }),
        });
        expect(container.querySelectorAll('summary').length).toBeGreaterThan(3);
        expect(container.querySelectorAll('summary a')).toHaveLength(0);
    });

    it('a warning that is not a failure uses status, and a failure uses alert', () => {
        show({
            state: state({ lastError: 'It broke.', lastErrorAt: hoursAgo(1) }),
            runs: [renovateRun({ id: 'run-2' }), renovateRun({ id: 'run-1', startedAt: '2026-10-29T02:20:00Z', finishedAt: '2026-10-29T02:30:00Z' })],
        });
        expect(screen.getByRole('status').textContent).toBe('No run started on Sunday 1 Nov 2026.');
        expect(screen.getByRole('alert').textContent).toContain('It broke.');
    });

    describe('phone layout', () => {
        it('tables keep their roles when the phone layout makes them blocks', () => {
            const { container } = show({ state: state({ model: fullModel() }), runs: [renovateRun()] });
            expect(container.querySelectorAll('table:not([role="table"])')).toHaveLength(0);
            expect(container.querySelectorAll('tr:not([role="row"])')).toHaveLength(0);
            expect(container.querySelectorAll('td:not([role="cell"])')).toHaveLength(0);
            expect(container.querySelectorAll('th:not([role="columnheader"])')).toHaveLength(0);
        });

        it('every cell names its column for the phone layout', () => {
            show({ state: state({ model: fullModel() }), runs: [renovateRun()] });
            const labels = (name: string) => {
                const row = within(section(name)).getAllByRole('row')[1];
                return [...row.querySelectorAll('[data-phone-label]')].map((label) => label.textContent?.trim());
            };
            expect(labels('Needs your approval')).toEqual(['Repo', 'Title', 'Age', 'Checks', 'Links']);
            expect(labels('In cooldown')).toEqual(['Repo', 'Update', 'Cooldown', 'PR', 'Links']);
            expect(labels('Other open PRs')).toEqual(['Repo', 'Title', 'Age', 'Checks', 'Links']);
            expect(labels('Problems')).toEqual(['Kind', 'Repo', 'Package', 'Details']);
            expect(labels('Run history')).toEqual(['Planned', 'Started', 'Delay', 'Duration', 'Conclusion', 'Kind']);
        });

        it('values that need a name show it, and others are for screen readers only', () => {
            show({ state: state({ model: fullModel() }) });
            const row = within(section('Needs your approval')).getAllByRole('row')[1];
            const label = (text: string) => [...row.querySelectorAll('[data-phone-label]')].find((item) => item.textContent?.trim() === text);
            expect(label('Age')?.className).not.toContain('sr-only');
            expect(label('Checks')?.className).not.toContain('sr-only');
            expect(label('Repo')?.className).toContain('sr-only');
        });
    });

    describe('In cooldown', () => {
        const END = '2026-11-04T17:00:00.000Z';
        const shared = { dep: 'example-vendor/ops-actions', newVersion: 'v9.44.0', cooldownEnd: END, sourceUrl: 'https://github.com/example-vendor/ops-actions' };
        const inRepo = (name: string, overrides: Partial<UpdateRow> = {}) =>
            update({ ...shared, repo: `example-org/${name}`, branch: 'renovate/github-actions', ...overrides });
        const cooldownModel = (rows: UpdateRow[]) => state({ model: model({ cooldown: rows }) });
        const bodyRows = () => within(section('In cooldown')).getAllByRole('row').slice(1).filter((row) => row.closest('thead') === null && row.parentElement?.closest('details') === null);

        it('identical updates become one row with the repo count, progress and expected PR', () => {
            show({ state: cooldownModel([inRepo('app-one'), inRepo('app-two'), inRepo('app-three')]) });
            const rows = bodyRows();
            expect(rows).toHaveLength(1);
            expect(rows[0].textContent).toContain('example-vendor/ops-actions to v9.44.0');
            expect(rows[0].textContent).toContain('3 repos');
            expect(rows[0].textContent).toContain('2 days left');
            expect(rows[0].textContent).toContain('Expected Sun 8 Nov 03:15');
            expect(within(rows[0]).getAllByRole('progressbar')).toHaveLength(1);
        });

        it('a closed details on the row lists each repo with its links', () => {
            show({ state: cooldownModel([inRepo('app-one', { dashboardIssue: 12 }), inRepo('app-two', { dashboardIssue: 7 })]) });
            const details = bodyRows()[0].querySelector('details');
            expect(details?.hasAttribute('open')).toBe(false);
            expect(hrefs(details as HTMLElement)).toEqual([
                'https://github.com/example-org/app-one',
                'https://github.com/example-vendor/ops-actions/releases',
                'https://github.com/example-org/app-one/issues/12',
                'https://github.com/example-org/app-two',
                'https://github.com/example-vendor/ops-actions/releases',
                'https://github.com/example-org/app-two/issues/7',
            ]);
        });

        it('one repo is a normal row with no details', () => {
            show({ state: cooldownModel([inRepo('app-one')]) });
            const rows = bodyRows();
            expect(rows[0].querySelector('details')).toBeNull();
            expect(rows[0].textContent).not.toContain('1 repo');
            expect(hrefs(rows[0])).toContain('https://github.com/example-org/app-one');
        });

        it('the same dep with another end or another version stays a separate row', () => {
            show({
                state: cooldownModel([
                    inRepo('app-one'),
                    inRepo('app-two', { cooldownEnd: '2026-11-05T17:00:00.000Z' }),
                    inRepo('app-three', { newVersion: 'v9.45.0' }),
                ]),
            });
            expect(bodyRows()).toHaveLength(3);
        });

        it('rows with another expected PR stay separate, so that date is never wrong', () => {
            show({ state: cooldownModel([inRepo('app-one'), inRepo('app-two', { cooldownEnd: '2026-11-09T17:00:00.000Z' })]) });
            const rows = bodyRows();
            expect(rows).toHaveLength(2);
            expect(rows[1].textContent).toContain('Expected Sun 15 Nov 03:15');
        });

        it('the section count states updates and rows when they differ', () => {
            show({ state: cooldownModel([inRepo('app-one'), inRepo('app-two'), inRepo('app-three'), update()]) });
            expect(section('In cooldown').querySelector('h2')?.textContent).toBe('In cooldown4 updates in 2 rows');
        });

        it('the section count handles a single group', () => {
            show({ state: cooldownModel([inRepo('app-one'), inRepo('app-two')]) });
            expect(section('In cooldown').querySelector('h2')?.textContent).toBe('In cooldown2 updates in 1 row');
        });

        it('a filtered section count states only updates', () => {
            show({ state: cooldownModel([inRepo('app-one'), inRepo('app-two'), inRepo('tool-three'), update()]) });
            fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'app-' } });
            expect(section('In cooldown').querySelector('h2')?.textContent).toBe('In cooldown3 of 4 updates');
        });

        it('the section count is one number when nothing is grouped', () => {
            show({ state: cooldownModel([inRepo('app-one'), update({ repo: 'example-org/app-two' })]) });
            expect(section('In cooldown').querySelector('h2')?.textContent).toBe('In cooldown2');
        });

        it('tags stay on the group row', () => {
            show({ state: cooldownModel([inRepo('app-one', { tags: ['Major'] }), inRepo('app-two', { tags: ['Major', 'No release date'] })]) });
            const summary = bodyRows()[0].querySelector('summary')?.textContent;
            expect(summary).toContain('Major');
            expect(summary).toContain('No release date');
        });

        it('sorts by the soonest end', () => {
            show({
                state: cooldownModel([
                    update({ dep: 'late', cooldownEnd: '2026-11-06T17:00:00.000Z' }),
                    inRepo('app-one'),
                    inRepo('app-two'),
                    update({ dep: 'middle', cooldownEnd: '2026-11-05T17:00:00.000Z' }),
                ]),
            });
            const text = bodyRows().map((row) => row.textContent);
            expect(text[0]).toContain('example-vendor/ops-actions');
            expect(text[1]).toContain('middle to');
            expect(text[2]).toContain('late to');
        });

        it('sorts by time, not by the text of the date', () => {
            show({
                state: cooldownModel([
                    update({ dep: 'later', cooldownEnd: '2026-11-04T17:30:00Z' }),
                    update({ dep: 'sooner', cooldownEnd: '2026-11-04T18:00:00+01:00' }),
                ]),
            });
            const text = bodyRows().map((row) => row.textContent);
            expect(text[0]).toContain('sooner to');
            expect(text[1]).toContain('later to');
        });

        it('a row with no end sorts last', () => {
            show({
                state: cooldownModel([
                    update({ dep: 'no-end', cooldownEnd: null }),
                    update({ dep: 'with-end', cooldownEnd: '2026-11-06T17:00:00Z' }),
                ]),
            });
            const text = bodyRows().map((row) => row.textContent);
            expect(text[0]).toContain('with-end to');
            expect(text[1]).toContain('no-end to');
        });

        it('the repo filter matches any repo in the group, and the row shows only that repo', () => {
            show({ state: cooldownModel([inRepo('app-one'), inRepo('app-two'), inRepo('app-three')]) });
            fireEvent.change(screen.getByLabelText('Repo'), { target: { value: 'example-org/app-two' } });
            const rows = bodyRows();
            expect(rows).toHaveLength(1);
            expect(rows[0].querySelector('details')).toBeNull();
            expect(hrefs(rows[0])).toContain('https://github.com/example-org/app-two');
            expect(hrefs(rows[0])).not.toContain('https://github.com/example-org/app-one');
            expect(section('In cooldown').querySelector('h2')?.textContent).toBe('In cooldown1 of 3 updates');
        });

        it('the text filter matches the dep and keeps the group', () => {
            show({ state: cooldownModel([inRepo('app-one'), inRepo('app-two'), update()]) });
            fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'OPS-ACTIONS' } });
            const rows = bodyRows();
            expect(rows).toHaveLength(1);
            expect(rows[0].textContent).toContain('2 repos');
        });

        it('the text filter matches a repo and shows only the matching repos, opened', () => {
            show({ state: cooldownModel([inRepo('app-one'), inRepo('app-two'), inRepo('tool-three')]) });
            fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'app-' } });
            const rows = bodyRows();
            expect(rows[0].textContent).toContain('2 repos');
            expect(rows[0].querySelector('details')?.hasAttribute('open')).toBe(true);
            expect(hrefs(rows[0])).not.toContain('https://github.com/example-org/tool-three');
        });

        it('the text filter does not match a branch the section does not show', () => {
            show({ state: cooldownModel([inRepo('app-one')]) });
            fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'renovate/github' } });
            expect(section('In cooldown').textContent).toContain('No rows match the filters.');
        });
    });

    describe('Waiting for Sunday', () => {
        const pins = Array.from({ length: 5 }, (_, index) =>
            update({ dep: `pin-${index}`, newVersion: '1.0.0', branch: 'renovate/pin-dependencies', cooldownEnd: null, daysLeft: null }),
        );
        const waitingModel = () =>
            model({
                waiting: [
                    ...pins,
                    update({ repo: 'example-org/app-two', dep: 'node', newVersion: '26.1.0', branch: 'renovate/docker-node', tags: ['No release date', 'Major'], cooldownEnd: null, daysLeft: null }),
                ],
            });

        it('groups rows by repo and branch, collapsed, with the count and expected PR', () => {
            show({ state: state({ model: waitingModel() }) });
            const waiting = section('Waiting for Sunday');
            const outer = waiting.querySelector('details');
            expect(outer?.hasAttribute('open')).toBe(false);
            expect(outer?.querySelector('summary')?.textContent).toContain('6 updates in 2 branches');
            const groups = [...waiting.querySelectorAll<HTMLDetailsElement>('details details')];
            expect(groups).toHaveLength(2);
            expect(groups.every((group) => !group.hasAttribute('open'))).toBe(true);
            const first = groups[0].querySelector('summary')?.textContent;
            expect(first).toContain('app-one');
            expect(first).toContain('renovate/pin-dependencies');
            expect(first).toContain('5 updates');
            expect(first).toContain('Expected Sun 8 Nov 03:15');
            expect(hrefs(groups[0])).toEqual(expect.arrayContaining(['https://github.com/example-org/app-one', 'https://github.com/example-org/app-one/issues/12']));
            const second = groups[1].querySelector('summary')?.textContent;
            expect(second).toContain('1 update');
            expect(second).toContain('Major');
            expect(second).toContain('No release date');
        });

        it('a filter reaches the rows inside the groups and opens them', () => {
            show({ state: state({ model: waitingModel() }) });
            fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'pin-3' } });
            const waiting = section('Waiting for Sunday');
            const groups = [...waiting.querySelectorAll('details')];
            expect(groups).toHaveLength(2);
            expect(groups.every((group) => group.hasAttribute('open'))).toBe(true);
            expect(waiting.textContent).toContain('pin-3 to 1.0.0');
            expect(waiting.textContent).not.toContain('pin-2 to 1.0.0');
            expect(waiting.textContent).toContain('1 update');
        });

        it('closes again when the filter is cleared', () => {
            show({ state: state({ model: waitingModel() }) });
            fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'pin-3' } });
            fireEvent.change(screen.getByLabelText('Text'), { target: { value: '' } });
            const groups = [...section('Waiting for Sunday').querySelectorAll('details')];
            expect(groups.every((group) => !group.hasAttribute('open'))).toBe(true);
        });
    });

    describe('filters', () => {
        const rows = (name: string) => section(name).textContent ?? '';

        it('repo filter, text filter and "No release date" filter narrow the rows without moving the sections', () => {
            show({ state: state({ model: fullModel() }), runs: [renovateRun()] });
            expect(headings()).toEqual(SECTIONS);

            fireEvent.change(screen.getByLabelText('Repo'), { target: { value: 'example-org/app-two' } });
            expect(headings()).toEqual(SECTIONS);
            expect(rows('Needs your approval')).toContain('Update lodash to v5');
            expect(rows('Needs your approval')).not.toContain('Update vite to v9');
            expect(rows('In cooldown')).toContain('eslint to 10.0.1');
            expect(rows('In cooldown')).not.toContain('typescript to 7.1.0');
            expect(rows('Waiting for Sunday')).toContain('node to 26.1.0');
            expect(rows('Waiting for Sunday')).not.toContain('rxjs to 7.8.2');
            expect(rows('Problems')).toContain('The lockfile cannot be read.');
            expect(rows('Problems')).not.toContain('uuidv4');
            fireEvent.change(screen.getByLabelText('Repo'), { target: { value: '' } });

            fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'SERILOG' } });
            expect(headings()).toEqual(SECTIONS);
            expect(rows('Other open PRs')).toContain('Update Serilog to v4');
            expect(rows('Needs your approval')).toContain('No rows match the filters.');
            expect(rows('Problems')).toContain('No rows match the filters.');
            fireEvent.change(screen.getByLabelText('Text'), { target: { value: '' } });

            fireEvent.click(screen.getByLabelText('No release date'));
            expect(headings()).toEqual(SECTIONS);
            expect(rows('Waiting for Sunday')).toContain('node to 26.1.0');
            expect(rows('Waiting for Sunday')).not.toContain('rxjs to 7.8.2');
            expect(rows('In cooldown')).toContain('No rows match the filters.');
            expect(rows('Run history')).toContain('Mon 2 Nov 03:20');
        });

        it('a section with no data keeps its own text while a filter is on', () => {
            show({ state: state({ model: model({ otherPrs: [pr()] }) }) });
            fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'no such text' } });
            expect(rows('Needs your approval')).toContain('Nothing needs your approval.');
            expect(rows('Other open PRs')).toContain('No rows match the filters.');
        });

        it('the repo filter lists each repo once', () => {
            show({ state: state({ model: fullModel() }) });
            const options = within(screen.getByLabelText('Repo')).getAllByRole('option').map((option) => option.textContent);
            expect(options).toEqual(['All repos', 'app-one', 'app-two']);
        });
    });
});
