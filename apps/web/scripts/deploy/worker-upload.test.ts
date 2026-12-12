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
let filterHonored: boolean;
let workerSecrets: Set<string>;
let failingDelete: string | undefined;
let deployedWorker: string;

function runWrangler([, command, ...args]: readonly string[]): Reply {
	if (command !== 'secret') return { exitCode: 1, stderr: `unexpected wrangler ${command}` };
	const target = args.includes('--name') ? args[args.indexOf('--name') + 1] : 'saas-starter';
	if (target !== deployedWorker) return { exitCode: 1, stderr: `Worker "${target}" not found.` };
	if (args[0] === 'list') {
		return {
			stdout: JSON.stringify([...workerSecrets].map((name) => ({ name, type: 'secret_text' })))
		};
	}
	const name = args[1] ?? '';
	if (args[0] !== 'delete' || name === failingDelete) return { exitCode: 1, stderr: 'API error' };
	workerSecrets.delete(name);
	return {};
}

function runVarlockWrangler(request: SpawnRequest): Reply {
	if (request.command !== 'bunx') {
		return request.command === 'git' ? { stdout: `${COMMIT}\trefs/heads/feature\n` } : {};
	}
	if (request.args[0] === 'wrangler') return runWrangler(request.args);
	const result = spawnSync(
		path.join(WEB_ROOT, 'node_modules/.bin', request.args[0] ?? ''),
		request.args.slice(1),
		{
			cwd: WEB_ROOT,
			encoding: 'utf8',
			env: {
				...request.env,
				...(filterHonored ? {} : { _VARLOCK_FILTER: undefined }),
				PATH: `${workDir}${path.delimiter}${process.env.PATH}`
			}
		}
	);
	if (result.status !== 0) return { exitCode: result.status ?? 1, stderr: result.stderr };
	if (request.args[0] !== 'varlock-wrangler') return { stdout: result.stdout };
	const secrets = JSON.parse(readFileSync(`${capture}.secrets`, 'utf8')) as Record<string, string>;
	uploaded = {
		vars: readFileSync(`${capture}.vars`, 'utf8').split('\n').filter(Boolean),
		secrets,
		blob: Object.keys((JSON.parse(secrets.__VARLOCK_ENV ?? '{}') as { config: object }).config)
	};
	for (const name of Object.keys(secrets)) workerSecrets.add(name);
	return {};
}

const PRODUCTION = { WORKERS_CI: '1', WORKERS_CI_BRANCH: 'main' };
const STALE_BUILD_SECRETS = [
	'CONVEX_DEPLOY_KEY',
	'CONVEX_MANAGEMENT_TOKEN',
	'CONVEX_PREVIEW_DEPLOY_KEY'
];
const RUNTIME_SECRETS = ['CONVEX_INTERNAL_URL', 'AUTH_E2E_TEST_SECRET', 'SECRET_OUTSIDE_SCHEMA'];

beforeEach(() => {
	uploaded = undefined;
	filterHonored = true;
	workerSecrets = new Set([...STALE_BUILD_SECRETS, ...RUNTIME_SECRETS]);
	failingDelete = undefined;
	deployedWorker = 'saas-starter';
	vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => rmSync(workDir, { recursive: true, force: true }));

const UPLOADS = [
	{
		name: 'production deploy',
		entry: publish,
		env: PRODUCTION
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
];

describe('Worker upload', () => {
	it.each(UPLOADS)(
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

	it.each(UPLOADS)(
		'$name uploads nothing when varlock ignores the filter',
		async ({ entry, env }) => {
			filterHonored = false;
			const h = harness({ ...env, ...BUILD_CREDENTIALS, ...RUNTIME }, runVarlockWrangler);
			await expect(entry(h.execution)).rejects.toThrow('varlock ignored _VARLOCK_FILTER');
			expect(uploaded).toBeUndefined();
		},
		60_000
	);

	it('production deploy deletes the deploy-tagged secrets an older upload left on the Worker', async () => {
		await publish(harness({ ...PRODUCTION, ...RUNTIME }, runVarlockWrangler).execution);
		expect([...workerSecrets]).toEqual(expect.arrayContaining(RUNTIME_SECRETS));
		for (const name of STALE_BUILD_SECRETS) expect(workerSecrets).not.toContain(name);
	}, 60_000);

	it('production deploy deletes the secrets on the Worker that Workers Builds names', async () => {
		deployedWorker = 'connected-worker';
		const env = { ...PRODUCTION, ...RUNTIME, WRANGLER_CI_OVERRIDE_NAME: deployedWorker };
		await publish(harness(env, runVarlockWrangler).execution);
		for (const name of STALE_BUILD_SECRETS) expect(workerSecrets).not.toContain(name);
	}, 60_000);

	it('production deploy fails when a secret delete fails', async () => {
		failingDelete = 'CONVEX_MANAGEMENT_TOKEN';
		await expect(
			publish(harness({ ...PRODUCTION, ...RUNTIME }, runVarlockWrangler).execution)
		).rejects.toThrow('Deleting the Worker secret CONVEX_MANAGEMENT_TOKEN failed.');
	}, 60_000);
});
