import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeAppId, fakeClientId, fakeKey, fakeToken, newFakeState, startFakeGitHub, type FakeState } from '@/lib/github/fake-github';
import { writeToken } from './token';

let state: FakeState;
let server: Server;
let url: string;
let dir: string;
let file: string;

beforeEach(async () => {
    state = newFakeState();
    ({ server, url } = await startFakeGitHub(state));
    dir = mkdtempSync(join(tmpdir(), 'token-test-'));
    file = join(dir, 'token');
});

afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
});

const env = (overrides: Record<string, string | undefined> = {}) => ({
    RENOVATE_GITHUB_CLIENT_ID: fakeClientId,
    RENOVATE_GITHUB_PRIVATE_KEY: fakeKey,
    RENOVATE_TOKEN_FILE: file,
    GITHUB_API_URL: url,
    GITHUB_TIMEOUT_MS: '2000',
    ...overrides,
});

describe('writeToken', () => {
    it('writes only the token, readable by owner and group', async () => {
        const error = vi.fn();
        expect(await writeToken(env(), { error })).toBe(0);
        expect(readFileSync(file, 'utf8')).toBe(fakeToken);
        expect(state.tokensCreated).toEqual([42]);
        expect(error).not.toHaveBeenCalled();
        if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o640);
    });

    it('accepts a numeric app ID too, and a key with literal backslash n sequences', async () => {
        expect(await writeToken(env({ RENOVATE_GITHUB_CLIENT_ID: fakeAppId, RENOVATE_GITHUB_PRIVATE_KEY: fakeKey.replace(/\n/g, '\\n') }), { error: vi.fn() })).toBe(0);
        expect(readFileSync(file, 'utf8')).toBe(fakeToken);
    });

    it('replaces an existing file and sets its mode', async () => {
        writeFileSync(file, 'old', { mode: 0o666 });
        expect(await writeToken(env(), { error: vi.fn() })).toBe(0);
        expect(readFileSync(file, 'utf8')).toBe(fakeToken);
        if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o640);
    });

    it.each([
        ['RENOVATE_TOKEN_FILE', { RENOVATE_TOKEN_FILE: '' }, 'RENOVATE_TOKEN_FILE is not set.'],
        ['RENOVATE_GITHUB_CLIENT_ID', { RENOVATE_GITHUB_CLIENT_ID: undefined }, 'Could not create the token: RENOVATE_GITHUB_CLIENT_ID is not set.'],
        ['RENOVATE_GITHUB_PRIVATE_KEY', { RENOVATE_GITHUB_PRIVATE_KEY: ' ' }, 'Could not create the token: RENOVATE_GITHUB_PRIVATE_KEY is not set.'],
    ])('without %s it logs why, writes nothing and exits 0', async (_name, overrides, message) => {
        const error = vi.fn();
        expect(await writeToken(env(overrides), { error })).toBe(0);
        expect(error).toHaveBeenCalledWith(message);
        expect(existsSync(file)).toBe(false);
    });

    it('logs a short error when the app is not installed for the owner, writes nothing and exits 0', async () => {
        state.installations = [{ id: 1, account: { login: 'someone-else' } }];
        const error = vi.fn();
        expect(await writeToken(env(), { error })).toBe(0);
        expect(error).toHaveBeenCalledWith('Could not create the token: The GitHub App is not installed for sondresjolyst.');
        expect(existsSync(file)).toBe(false);
    });

    it('never logs the key or the token', async () => {
        const error = vi.fn();
        const log = vi.spyOn(console, 'log').mockImplementation(() => {});
        try {
            await writeToken(env(), { error });
            await writeToken(env({ RENOVATE_GITHUB_PRIVATE_KEY: 'not-a-key-SECRET' }), { error });
            await writeToken(env({ RENOVATE_TOKEN_FILE: join(dir, 'missing', 'token') }), { error });
            const logged = JSON.stringify([error.mock.calls, log.mock.calls]);
            expect(logged).not.toContain(fakeToken);
            expect(logged).not.toContain('SECRET');
            expect(logged).not.toContain('BEGIN');
            expect(error).toHaveBeenCalledWith(expect.stringMatching(/^Could not write the token file \(.*code=ENOENT/));
        } finally {
            log.mockRestore();
        }
    });
});
