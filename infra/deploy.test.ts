import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'bun:test';
import { buildEnvFor } from './app.ts';
import { gateEnv } from './credentials.ts';
import { deploy, type EntryDeps, type PullRequestState } from './deploy.ts';
import { RUN_KEY_ACTIONS, runKeyProps } from './run-key.ts';

const SHA = 'c'.repeat(40);
const STARTED_AT = Date.UTC(2026, 11, 6, 12);
const ZONE_ENV = { WORKERS_SUBDOMAIN: 'zone', CONVEX_PROJECT_ID: '7' };

interface Run {
	readonly command: readonly string[];
	readonly env: NodeJS.ProcessEnv;
}

function entry(
	env: NodeJS.ProcessEnv,
	pullRequest: PullRequestState = { open: true, headSha: SHA }
) {
	const runs: Run[] = [];
	const logs: string[] = [];
	const deps: EntryDeps = {
		env: { ...ZONE_ENV, ...env },
		now: () => STARTED_AT,
		checkedOutSha: () => SHA,
		pullRequest: async () => pullRequest,
		run: async (command, options) => {
			runs.push({ command, env: options.env });
			return 0;
		},
		log: (line) => logs.push(line)
	};
	const alchemy = () => runs.find((run) => run.command.includes('deploy'));
	return { deps, runs, logs, alchemy };
}

const sameOrigin = (_build: string, platformUrl: string) => platformUrl;

describe('deploy entry', () => {
	it('starts every child with telemetry off and the Convex CLI in CI mode', async () => {
		const { deps, runs, alchemy } = entry({ VERCEL: '1', CI: '', DO_NOT_TRACK: '' });
		expect(await deploy(['--stage', 'pr-7'], deps, sameOrigin)).toBe(0);
		expect(runs).toHaveLength(2);
		for (const run of runs)
			expect(run.env).toMatchObject({ DO_NOT_TRACK: '1', CI: 'true', VERCEL: '' });
		expect(alchemy()?.command.slice(1)).toEqual(['deploy', '--stage', 'pr-7', '--yes']);
	});

	it.each([
		['closed', { open: false, headSha: SHA }],
		['moved to another head', { open: true, headSha: 'd'.repeat(40) }]
	])('deploys nothing for a pull request that is %s', async (_case, pullRequest) => {
		const { deps, runs, logs } = entry({}, pullRequest);
		expect(await deploy(['--stage', 'pr-7'], deps, sameOrigin)).toBe(0);
		expect(runs).toEqual([]);
		expect(logs).toHaveLength(1);
	});

	it('refuses a conflicting production origin before any child starts', async () => {
		const { deps, runs } = entry({});
		const conflicting = () => {
			throw new Error('PUBLIC_SITE_URL conflicts with SITE_URL.');
		};
		await expect(deploy(['--stage', 'prod'], deps, conflicting)).rejects.toThrow(
			'conflicts with SITE_URL'
		);
		expect(runs).toEqual([]);
	});

	it('expires the run key at least 30 minutes after the end of the job timeout', async () => {
		const { deps, alchemy } = entry({ DEPLOY_JOB_TIMEOUT_MINUTES: '45' });
		await deploy(['--stage', 'prod'], deps, sameOrigin);
		const expiresAt = Number(alchemy()?.env.DEPLOY_RUN_KEY_EXPIRES_AT);
		const jobEnd = STARTED_AT + 45 * 60_000;
		expect(expiresAt - jobEnd).toBeGreaterThanOrEqual(30 * 60_000);
		expect(alchemy()?.env).toMatchObject({
			DEPLOY_SHA: SHA,
			DEPLOY_RUN_KEY_NAME: expect.any(String)
		});
	});

	it('names a new run key for each job attempt', async () => {
		const first = entry({ GITHUB_RUN_ID: '9', GITHUB_RUN_ATTEMPT: '1' });
		const second = entry({ GITHUB_RUN_ID: '9', GITHUB_RUN_ATTEMPT: '2' });
		await deploy(['--stage', 'prod'], first.deps, sameOrigin);
		await deploy(['--stage', 'prod'], second.deps, sameOrigin);
		expect(first.alchemy()?.env.DEPLOY_RUN_KEY_NAME).not.toBe(
			second.alchemy()?.env.DEPLOY_RUN_KEY_NAME
		);
	});

	it('passes --adopt only on request', async () => {
		const { deps, alchemy } = entry({});
		await deploy(['--stage', 'prod', '--adopt'], deps, sameOrigin);
		expect(alchemy()?.command.slice(1)).toEqual(['deploy', '--stage', 'prod', '--yes', '--adopt']);
	});
});

describe('run key', () => {
	it('carries exactly the three actions the gates use', () => {
		expect(runKeyProps('deployment', { name: 'k', expiresAt: 1 }).allowedActions).toEqual([
			'deployment:functions:runInternalMutations',
			'deployment:functions:runInternalQueries',
			'deployment:env:view'
		]);
		expect(RUN_KEY_ACTIONS).toHaveLength(3);
	});
});

const SENTINELS = Object.fromEntries(
	[
		'CLOUDFLARE_API_TOKEN',
		'CLOUDFLARE_API_KEY',
		'CLOUDFLARE_EMAIL',
		'CLOUDFLARE_ACCOUNT_EMAIL',
		'CONVEX_ACCESS_TOKEN',
		'CF_API_TOKEN',
		'CONVEX_MANAGEMENT_TOKEN',
		'CONVEX_DEPLOY_KEY',
		'CONVEX_PREVIEW_DEPLOY_KEY'
	].map((name) => [name, `${name.toLowerCase()}-sentinel`])
);

const sentinelsIn = (env: Record<string, string>) =>
	Object.entries(env).filter(([, value]) => value.includes('-sentinel'));

function childEnvironment(overlay: Record<string, string>): Record<string, string> {
	const child = spawnSync(
		process.execPath,
		['-e', 'process.stdout.write(JSON.stringify(process.env))'],
		{ env: { ...process.env, ...SENTINELS, ...overlay }, encoding: 'utf8' }
	);
	expect(child.status).toBe(0);
	return JSON.parse(child.stdout);
}

describe('credentials of the deploy process', () => {
	it('reach no gate, which gets its run key alone', () => {
		const seen = childEnvironment(gateEnv('prod:team|run-key-value'));
		expect(sentinelsIn(seen)).toEqual([]);
		expect(seen.CONVEX_DEPLOY_KEY).toBe('prod:team|run-key-value');
	});

	it('reach no build, which gets no key at all', () => {
		const build = buildEnvFor({
			build: 'preview',
			origin: 'https://app.example.test',
			sha: SHA,
			convex: { url: 'https://stage.convex.cloud', siteUrl: 'https://stage.convex.site' }
		});
		const seen = childEnvironment(build);
		expect(sentinelsIn(seen)).toEqual([]);
		expect(seen.CONVEX_DEPLOY_KEY).toBe('');
		expect(seen).toMatchObject({
			CLOUDFLARE_BUILD: 'preview',
			PUBLIC_CONVEX_URL: 'https://stage.convex.cloud'
		});
	});
});
