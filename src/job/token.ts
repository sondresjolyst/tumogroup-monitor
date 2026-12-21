import { chmod, writeFile } from 'node:fs/promises';
import { GitHubError, createInstallationToken, readAppSettings, type AppSettings } from '@/lib/github/client';
import { describeError } from './errors';

export const TOKEN_NAMES = { appId: 'RENOVATE_GITHUB_CLIENT_ID', privateKey: 'RENOVATE_GITHUB_PRIVATE_KEY' };

export interface TokenDeps {
    createToken?: (settings: AppSettings) => Promise<string>;
    error?: (message: string) => void;
}

/**
 * Writes an installation token for Renovate to RENOVATE_TOKEN_FILE and returns the exit code.
 * The file is readable by the owner and the pod group, so the Renovate container can read it. Only the token goes in it, and neither the token nor the key is ever logged.
 */
export async function writeToken(env: Record<string, string | undefined>, deps: TokenDeps = {}): Promise<number> {
    const error = deps.error ?? console.error;
    const file = env.RENOVATE_TOKEN_FILE?.trim();
    if (!file) {
        error('RENOVATE_TOKEN_FILE is not set.');
        return 1;
    }
    let token: string;
    try {
        token = await (deps.createToken ?? createInstallationToken)(readAppSettings(env, TOKEN_NAMES));
    } catch (caught) {
        error(caught instanceof GitHubError ? `Could not create the token: ${caught.message}.` : `Could not create the token (${describeError(caught)}).`);
        return 1;
    }
    try {
        await writeFile(file, token, { mode: 0o640 });
        // The mode above only applies to a new file.
        await chmod(file, 0o640);
    } catch (caught) {
        error(`Could not write the token file (${describeError(caught)}).`);
        return 1;
    }
    console.log('Wrote the Renovate token.');
    return 0;
}
