import { chmod, rename, rm, writeFile } from 'node:fs/promises';
import { GitHubError, createInstallationToken, readAppSettings, type AppSettings } from '@/lib/github/client';
import { describeError } from './errors';

export const TOKEN_NAMES = { appId: 'RENOVATE_GITHUB_CLIENT_ID', privateKey: 'RENOVATE_GITHUB_PRIVATE_KEY' };

export interface TokenDeps {
    createToken?: (settings: AppSettings) => Promise<string>;
    error?: (message: string) => void;
}

/** Writes the whole token or nothing, so the Renovate container never reads half a token. */
async function writeAtomically(file: string, token: string): Promise<void> {
    const temporary = `${file}.${process.pid}.tmp`;
    try {
        await writeFile(temporary, token, { mode: 0o640, flag: 'wx' });
        await chmod(temporary, 0o640);
        await rename(temporary, file);
    } catch (error) {
        await rm(temporary, { force: true }).catch(() => {});
        throw error;
    }
}

/**
 * Writes an installation token for Renovate to RENOVATE_TOKEN_FILE. The file is readable by the
 * owner and the pod group, so the Renovate container can read it. Only the token goes in it, and
 * neither the token nor the key is ever logged.
 *
 * Always returns 0. On a failure it logs a short reason and writes no file, so the pod goes on, the
 * Renovate container records the missing token, and the ingest job records the run.
 */
export async function writeToken(env: Record<string, string | undefined>, deps: TokenDeps = {}): Promise<number> {
    const error = deps.error ?? console.error;
    const file = env.RENOVATE_TOKEN_FILE?.trim();
    if (!file) {
        error('RENOVATE_TOKEN_FILE is not set.');
        return 0;
    }
    let token: string;
    try {
        token = await (deps.createToken ?? createInstallationToken)(readAppSettings(env, TOKEN_NAMES));
    } catch (caught) {
        error(caught instanceof GitHubError ? `Could not create the token: ${caught.message}.` : `Could not create the token (${describeError(caught)}).`);
        return 0;
    }
    try {
        await writeAtomically(file, token);
    } catch (caught) {
        error(`Could not write the token file (${describeError(caught)}).`);
        return 0;
    }
    console.log('Wrote the Renovate token.');
    return 0;
}
