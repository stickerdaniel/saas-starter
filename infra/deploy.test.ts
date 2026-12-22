import { describe, expect, it } from 'bun:test';
import { ALCHEMY_CLI, deploy, type EntryDeps, type PullRequestState } from './deploy.ts';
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
	pullRequest: PullRequestState = { open: true, headSha: SHA },
	remoteTip: () => Promise<string> = async () => SHA
) {
	const runs: Run[] = [];
	const logs: string[] = [];
	let attempted = false;
	const deps: EntryDeps = {
		env: { ...ZONE_ENV, ...env },
		now: () => STARTED_AT,
		checkedOutSha: () => SHA,
		engineHas: () => true,
		pullRequest: async () => pullRequest,
		remoteTip,
		onDeployAttempt: () => {
			attempted = true;
		},
		run: async (command, options) => {
			runs.push({ command, env: options.env });
			return 0;
		},
		log: (line) => logs.push(line)
	};
	const alchemy = () => runs.find((run) => run.command.includes('deploy'));
	return { deps, runs, logs, alchemy, deployAttempted: () => attempted };
}

const sameOrigin = (_build: string, platformUrl: string) => platformUrl;

describe('alchemy CLI', () => {
	it('runs under Bun, so the patched provider sources load', () => {
		const child = Bun.spawnSync([...ALCHEMY_CLI, '--help'], {
			env: {
				PATH: process.env.PATH,
				HOME: process.env.HOME,
				NODE_OPTIONS: '--import=data:text/javascript,process.stderr.write(%22node%20runtime%22)'
			},
			stdout: 'ignore',
			stderr: 'pipe'
		});
		expect(child.stderr.toString()).not.toContain('node runtime');
		expect(child.exitCode).toBe(0);
	}, 30_000);
});

describe('deploy entry', () => {
	it('starts every child with telemetry off and the Convex CLI in CI mode', async () => {
		const { deps, runs, alchemy } = entry({ VERCEL: '1', CI: '', DO_NOT_TRACK: '' });
		expect(await deploy(['--stage', 'pr-7'], deps, sameOrigin)).toBe(0);
		expect(runs).toHaveLength(1);
		for (const run of runs)
			expect(run.env).toMatchObject({ DO_NOT_TRACK: '1', CI: 'true', VERCEL: '' });
		expect(alchemy()?.command).toEqual([...ALCHEMY_CLI, 'deploy', '--stage', 'pr-7', '--yes']);
	});

	it.each(['prod', 'pr-7'])(
		'deploys %s from the committed translations and starts no Tolgee command',
		async (stage) => {
			const { deps, runs } = entry({ TOLGEE_API_KEY: 'tolgee-key-sentinel', SITE_URL: '' });
			expect(await deploy(['--stage', stage], deps, sameOrigin)).toBe(0);
			expect(runs.map(({ command }) => command)).toEqual([
				[...ALCHEMY_CLI, 'deploy', '--stage', stage, '--yes']
			]);
		}
	);

	it.each([
		['closed', { open: false, headSha: SHA }],
		['moved to another head', { open: true, headSha: 'd'.repeat(40) }]
	])('deploys nothing for a pull request that is %s', async (_case, pullRequest) => {
		const { deps, runs, logs } = entry({}, pullRequest);
		expect(await deploy(['--stage', 'pr-7'], deps, sameOrigin)).toBe(0);
		expect(runs).toEqual([]);
		expect(logs).toHaveLength(1);
	});

	describe('on a shared preview host', () => {
		const HOST = {
			DEPLOY_DOCKER_ENDPOINT: 'host=ssh://deploy@previews.example.test',
			DEPLOY_PREVIEW_ORIGIN: 'https://example-previews.dev',
			CONVEX_INSTANCE_SECRET: 'c'.repeat(64)
		};

		it.each([
			['network', 'network saas-starter-previews'],
			['container', 'container saas-starter-previews-proxy']
		])('starts nothing without the shared %s', async (missing, named) => {
			const { deps, runs, deployAttempted } = entry(HOST);
			const engineHas: EntryDeps['engineHas'] = (_endpoint, kind) => kind !== missing;
			await expect(
				deploy(['--stage', 'selfhost-pr-7'], { ...deps, engineHas }, sameOrigin)
			).rejects.toThrow(`needs the ${named} on its engine. Bootstrap the host first`);
			expect(runs).toEqual([]);
			expect(deployAttempted()).toBe(false);
		});

		it('deploys on a bootstrapped host and skips a moved pull request', async () => {
			const ready = entry(HOST);
			expect(await deploy(['--stage', 'selfhost-pr-7'], ready.deps, sameOrigin)).toBe(0);
			expect(ready.alchemy()?.command).toContain('selfhost-pr-7');
			const moved = entry(HOST, { open: true, headSha: 'd'.repeat(40) });
			expect(await deploy(['--stage', 'selfhost-pr-7'], moved.deps, sameOrigin)).toBe(0);
			expect(moved.runs).toEqual([]);
		});
	});

	const NEWER = 'd'.repeat(40);
	const TIP = { DEPLOY_TIP_REF: 'refs/heads/main' };

	it('deploys nothing when the tip ref moved past the checked-out commit', async () => {
		const { deps, runs, logs, deployAttempted } = entry(TIP, undefined, async () => NEWER);
		expect(await deploy(['--stage', 'prod'], deps, sameOrigin)).toBe(0);
		expect(runs).toEqual([]);
		expect(deployAttempted()).toBe(false);
		expect(logs.join('\n')).toContain(NEWER);
	});

	it('fails before any attempt when the tip ref is unreadable', async () => {
		const { deps, runs, deployAttempted } = entry(TIP, undefined, async () => {
			throw new Error('GitHub answered 403 for refs/heads/main.');
		});
		await expect(deploy(['--stage', 'prod'], deps, sameOrigin)).rejects.toThrow('403');
		expect(runs).toEqual([]);
		expect(deployAttempted()).toBe(false);
	});

	it('deploys the checked-out commit at the tip ref', async () => {
		const { deps, alchemy } = entry(TIP);
		expect(await deploy(['--stage', 'prod'], deps, sameOrigin)).toBe(0);
		expect(alchemy()?.command).toEqual([...ALCHEMY_CLI, 'deploy', '--stage', 'prod', '--yes']);
	});

	it('deploys prod behind the tip when no tip ref is set', async () => {
		const { deps, alchemy } = entry({}, undefined, async () => NEWER);
		expect(await deploy(['--stage', 'prod'], deps, sameOrigin)).toBe(0);
		expect(alchemy()?.env.DEPLOY_SHA).toBe(SHA);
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

	it('does not mark a deploy attempt for a malformed project ID', async () => {
		const { deps, deployAttempted } = entry({ CONVEX_PROJECT_ID: 'preview-project-slug' });
		await expect(deploy(['--stage', 'shadow'], deps, sameOrigin)).rejects.toThrow(
			'CONVEX_PROJECT_ID must be a positive integer'
		);
		expect(deployAttempted()).toBe(false);
	});

	it('marks the attempt even if the provider deploy fails', async () => {
		const { deps, deployAttempted } = entry({});
		const failedDeploy = {
			...deps,
			run: async (command: readonly string[]) => {
				if (!command.includes('deploy')) return 0;
				expect(deployAttempted()).toBe(true);
				return 1;
			}
		};
		expect(await deploy(['--stage', 'shadow'], failedDeploy, sameOrigin)).toBe(1);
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
		expect(alchemy()?.command).toEqual([
			...ALCHEMY_CLI,
			'deploy',
			'--stage',
			'prod',
			'--yes',
			'--adopt'
		]);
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
