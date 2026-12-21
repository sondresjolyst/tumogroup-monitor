import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GitHubError, type GitHubClient } from '@/lib/github/client';
import { fakeKey, fakeToken } from '@/lib/github/fake-github';
import type { PageModel, RenovatePr } from '@/lib/model/types';
import { main, refresh, runJob, type RefreshDeps } from './refresh';

const report = JSON.parse(readFileSync(new URL('../lib/model/fixtures/report.json', import.meta.url), 'utf8'));
const now = new Date('2026-11-02T10:00:00Z');
const RUN_ID = '00000000-0000-4000-8000-000000000005';

const oldModel = { counts: { needsApproval: 99 } } as unknown as PageModel;

let saved: { model: PageModel | null; error: string | null };
let calls: string[];
let client: GitHubClient;
let deps: RefreshDeps;

beforeEach(() => {
    saved = { model: oldModel, error: null };
    calls = [];
    client = {
        listOpenRenovatePrs: vi.fn(async (): Promise<RenovatePr[]> => []),
    };
    deps = {
        client,
        store: {
            applySchema: vi.fn(async () => void calls.push('applySchema')),
            pruneRuns: vi.fn(async () => void calls.push('pruneRuns')),
            readCurrentReport: vi.fn(async () => {
                calls.push('readCurrentReport');
                return { runId: RUN_ID, raw: report as unknown };
            }),
            recordRun: vi.fn(async () => 'unused'),
            saveSuccess: vi.fn(async (model: PageModel) => {
                calls.push('saveSuccess');
                saved.model = model;
                saved.error = null;
                return true;
            }),
            saveFailure: vi.fn(async (message: string) => {
                calls.push('saveFailure');
                saved.error = message;
            }),
            clearFailure: vi.fn(async () => {
                calls.push('clearFailure');
                saved.error = null;
            }),
        },
        log: vi.fn(),
    };
});

describe('refresh', () => {
    it('migrates, prunes, then saves a model built from the current report', async () => {
        await refresh(deps, now);
        expect(calls).toEqual(['applySchema', 'pruneRuns', 'readCurrentReport', 'saveSuccess']);
        expect(deps.store.saveSuccess).toHaveBeenCalledWith(expect.anything(), RUN_ID, now);
        expect(saved.model).not.toBe(oldModel);
        expect(saved.model).not.toHaveProperty('warnings');
    });

    it('does nothing and clears an old failure before any run has stored a report', async () => {
        deps.store.readCurrentReport = vi.fn(async () => null);
        saved.error = 'An old failure.';
        await refresh(deps, now);
        expect(saved.error).toBeNull();
        expect(calls).toContain('clearFailure');
        expect(deps.store.saveSuccess).not.toHaveBeenCalled();
        expect(deps.store.saveFailure).not.toHaveBeenCalled();
        expect(client.listOpenRenovatePrs).not.toHaveBeenCalled();
    });

    it('a stored report of a changed format calls saveFailure with the failing path and keeps the old model', async () => {
        deps.store.readCurrentReport = vi.fn(async () => ({ runId: RUN_ID, raw: { problems: [], repositories: { 'a/b': { status: 3 } } } }));
        await expect(refresh(deps, now)).rejects.toThrow();
        expect(saved.error).toContain('repositories.a/b.status');
        expect(saved.model).toBe(oldModel);
        expect(deps.store.saveSuccess).not.toHaveBeenCalled();
    });

    it('GitHub 500 on PR search calls saveFailure and leaves the model unchanged', async () => {
        client.listOpenRenovatePrs = vi.fn(async () => {
            throw new GitHubError('GitHub pull request search failed with status 500');
        });
        await expect(refresh(deps, now)).rejects.toThrow();
        expect(saved.error).toBe('GitHub pull request search failed with status 500.');
        expect(saved.model).toBe(oldModel);
    });

    it('a model that lost the race to a newer report is not an error', async () => {
        deps.store.saveSuccess = vi.fn(async () => false);
        await refresh(deps, now);
        expect(deps.store.saveFailure).not.toHaveBeenCalled();
        expect(JSON.stringify(vi.mocked(deps.log!).mock.calls)).toContain('newer report');
    });

    it('error messages and logs never contain the private key or a token', async () => {
        client.listOpenRenovatePrs = vi.fn(async () => {
            throw new Error(`failed with ${fakeToken} and ${fakeKey} and ${fakeKey.replace(/\n/g, '\\n')}`);
        });
        await expect(refresh(deps, now)).rejects.toThrow();
        const logged = JSON.stringify(vi.mocked(deps.log!).mock.calls);
        for (const text of [saved.error ?? '', logged]) {
            expect(text).not.toContain('ghs_');
            expect(text).not.toContain('BEGIN');
            expect(text).not.toContain('MII');
        }
        expect(saved.error).not.toBe('');
    });
});

describe('runJob', () => {
    it('returns 0 on success and 1 on failure', async () => {
        expect(await runJob(deps, now)).toBe(0);
        client.listOpenRenovatePrs = vi.fn(async () => {
            throw new GitHubError('boom');
        });
        expect(await runJob(deps, now)).toBe(1);
    });

    it('returns 1 when saving the failure also fails', async () => {
        client.listOpenRenovatePrs = vi.fn(async () => {
            throw new GitHubError('boom');
        });
        deps.store.saveFailure = vi.fn(async () => {
            throw new Error('db down');
        });
        expect(await runJob(deps, now)).toBe(1);
    });
});

describe('diagnosis and setup', () => {
    const logged = () => JSON.stringify(vi.mocked(deps.log!).mock.calls);

    it('logs the error code of a pg style error but not its message', async () => {
        const error = Object.assign(new Error('password authentication failed for postgres://app:hunter2@db.example:5432/x'), {
            code: '28P01',
        });
        deps.store.pruneRuns = vi.fn(async () => {
            throw error;
        });
        await expect(refresh(deps, now)).rejects.toThrow();
        expect(logged()).toContain('28P01');
        expect(logged()).not.toContain('hunter2');
        expect(logged()).not.toContain('postgres://');
        expect(saved.error).not.toContain('hunter2');
    });

    it('logs the cause code of a failed fetch', async () => {
        client.listOpenRenovatePrs = vi.fn(async () => {
            throw new Error('fetch failed https://u:hunter2@host', { cause: { code: 'ECONNREFUSED' } });
        });
        await expect(refresh(deps, now)).rejects.toThrow();
        expect(logged()).toContain('ECONNREFUSED');
        expect(logged()).not.toContain('hunter2');
    });

    it('sanitises links and free text on the success path', async () => {
        const dirty = {
            ...report,
            problems: [{ msg: 'Cannot reach https://user:hunter2@registry.example/pkg' }],
        };
        deps.store.readCurrentReport = vi.fn(async () => ({ runId: RUN_ID, raw: dirty as unknown }));
        await refresh(deps, now);
        expect(JSON.stringify(saved.model)).not.toContain('hunter2');
    });

    it('saves a failure when the client cannot be created', async () => {
        const code = await main({ DATABASE_URL: 'postgres://u:p@127.0.0.1:1/x', GITHUB_PRIVATE_KEY: fakeKey }, () => deps.store);
        expect(code).toBe(1);
        expect(saved.error).toBe('GITHUB_APP_ID is not set.');
    });
});
