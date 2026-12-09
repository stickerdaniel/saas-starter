// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main as upload } from '../cf-deploy';
import { main as publish } from '../cf-prod-deploy';
import type { SpawnRequest } from '../process/command-runner';
import { WEB_ROOT } from '../release/target';
import { COMMIT, harness, type Reply } from './__fixtures__/execution';

const BUILD_CREDENTIALS = {
	CONVEX_DEPLOY_KEY: 'prod:team|deploy-key-sentinel',
	CONVEX_PREVIEW_DEPLOY_KEY: 'preview:team:project|preview-key-sentinel',
	CONVEX_MANAGEMENT_TOKEN: 'management-token-sentinel',
	TOLGEE_API_KEY: 'tolgee-key-sentinel',
	AUTUMN_SECRET_KEY: 'autumn-key-sentinel',
	AUTUMN_PROD_SECRET_KEY: 'autumn-prod-key-sentinel',
	SENTRY_AUTH_TOKEN: 'sentry-token-sentinel',
	PREVIEW_BYPASS_SECRET: 'bypass-secret-sentinel',
	CF_ACCESS_CLIENT_ID: 'access-id-sentinel',
	CF_ACCESS_CLIENT_SECRET: 'access-secret-sentinel',
	CF_PURGE_TOKEN: 'purge-token-sentinel',
	RESEND_API_KEY: 'resend-key-sentinel',
	AUTH_EMAIL: 'sender-sentinel@example.com'
};
const RUNTIME = {
	PUBLIC_CONVEX_URL: 'https://runtime-backend.convex.cloud',
	PUBLIC_CONVEX_SITE_URL: 'https://runtime-backend.convex.site',
	CONVEX_INTERNAL_URL: 'http://runtime-backend.internal:3210'
};

const workDir = mkdtempSync(path.join(tmpdir(), 'worker-upload-'));
const capture = path.join(workDir, 'capture');
writeFileSync(
	path.join(workDir, 'wrangler'),
	`#!/bin/sh
: > "${capture}.vars"
while [ $# -gt 0 ]; do
  case "$1" in
    --var) printf '%s\\n' "\${2%%:*}" >> "${capture}.vars"; shift ;;
    --secrets-file) cat "$2" > "${capture}.secrets"; shift ;;
  esac
  shift
done
`
);
chmodSync(path.join(workDir, 'wrangler'), 0o755);

interface Upload {
	readonly vars: string[];
	readonly secrets: Record<string, string>;
	readonly blob: string[];
}

let uploaded: Upload | undefined;

function runVarlockWrangler(request: SpawnRequest): Reply {
	if (request.command !== 'bunx') {
		return request.command === 'git' ? { stdout: `${COMMIT}\trefs/heads/feature\n` } : {};
	}
	const result = spawnSync(
		path.join(WEB_ROOT, 'node_modules/.bin', request.args[0] ?? ''),
		request.args.slice(1),
		{
			cwd: WEB_ROOT,
			encoding: 'utf8',
			env: { ...request.env, PATH: `${workDir}${path.delimiter}${process.env.PATH}` }
		}
	);
	if (result.status !== 0) return { exitCode: result.status ?? 1, stderr: result.stderr };
	const secrets = JSON.parse(readFileSync(`${capture}.secrets`, 'utf8')) as Record<string, string>;
	uploaded = {
		vars: readFileSync(`${capture}.vars`, 'utf8').split('\n').filter(Boolean),
		secrets,
		blob: Object.keys((JSON.parse(secrets.__VARLOCK_ENV ?? '{}') as { config: object }).config)
	};
	return {};
}

beforeEach(() => {
	uploaded = undefined;
	vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => rmSync(workDir, { recursive: true, force: true }));

describe('Worker upload', () => {
	it.each([
		{
			name: 'production deploy',
			entry: publish,
			env: { WORKERS_CI: '1', WORKERS_CI_BRANCH: 'main' }
		},
		{
			name: 'preview version upload',
			entry: upload,
			env: {
				WORKERS_CI: '1',
				WORKERS_CI_BRANCH: 'feature',
				WORKERS_CI_COMMIT_SHA: COMMIT,
				WORKERS_NAME: 'worker'
			}
		}
	])(
		'$name keeps the build credentials out of the Worker',
		async ({ entry, env }) => {
			const h = harness({ ...env, ...BUILD_CREDENTIALS, ...RUNTIME }, runVarlockWrangler);
			await entry(h.execution);
			expect(uploaded).toBeDefined();
			const { vars, secrets, blob } = uploaded as Upload;
			const names = [...vars, ...Object.keys(secrets), ...blob];
			for (const name of Object.keys(BUILD_CREDENTIALS)) expect(names).not.toContain(name);
			for (const value of Object.values(BUILD_CREDENTIALS)) {
				expect(JSON.stringify(uploaded)).not.toContain(value);
			}
			expect([...vars, ...Object.keys(secrets)]).toEqual(
				expect.arrayContaining(Object.keys(RUNTIME))
			);
			expect(blob).toEqual(expect.arrayContaining(Object.keys(RUNTIME)));
		},
		60_000
	);
});
