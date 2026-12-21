import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../..', import.meta.url));
const runBundle = (file: string, env: Record<string, string>) =>
    spawnSync(process.execPath, [file], { cwd: root, encoding: 'utf8', env: { ...process.env, ...env } });

describe('job bundles', () => {
    beforeAll(() => {
        const build = spawnSync(process.execPath, ['scripts/build-job.mjs'], { cwd: root, encoding: 'utf8' });
        expect(build.status).toBe(0);
    }, 60_000);

    it.each([
        ['job/refresh.mjs', { DATABASE_URL: '' }, 'DATABASE_URL is not set.'],
        ['job/ingest.mjs', { DATABASE_URL: '' }, 'DATABASE_URL is not set.'],
        ['job/ingest.mjs', { DATABASE_URL: 'postgres://u:p@127.0.0.1:1/x', POD_NAME: '' }, 'POD_NAME is not set to a pod name.'],
    ])('%s loads as an ES module and names the missing setting, with a non-zero exit', (file, env, message) => {
        const run = runBundle(file, env);
        expect(run.stderr.trim()).toBe(message);
        expect(run.status).toBe(1);
    });

    it('job/token.mjs names the missing setting and exits 0, so the pod goes on', () => {
        const run = runBundle('job/token.mjs', { RENOVATE_TOKEN_FILE: '' });
        expect(run.stderr.trim()).toBe('RENOVATE_TOKEN_FILE is not set.');
        expect(run.status).toBe(0);
    });
});
