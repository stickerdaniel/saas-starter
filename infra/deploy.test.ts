import { describe, expect, it, spyOn } from 'bun:test';
import { ALCHEMY_CLI } from './alchemy-cli.ts';
import { deploy, processDeps, type EntryDeps, type PullRequestState } from './deploy.ts';
import type { HostObject } from './preview-host.ts';
import { PRODUCT } from './product.ts';
import type { LiveRelease } from './promotion.ts';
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
	let refused = false;
	const deps: EntryDeps = {
		env: { ...ZONE_ENV, ...env },
		now: () => STARTED_AT,
		checkedOutSha: () => SHA,
		engineHas: () => true,
		engineObjects: () => [],
		pullRequest: async () => pullRequest,
		remoteTip,
		liveRelease: async () => {
			throw new Error('Only a promotion reads the live release.');
		},
		contains: () => {
			throw new Error('Only a promotion compares commits.');
		},
		onDeployAttempt: () => {
			attempted = true;
		},
		onRefusal: () => {
			refused = true;
		},
		run: async (command, options) => {
			runs.push({ command, env: options.env });
			return 0;
		},
		log: (line) => logs.push(line)
	};
	const alchemy = () => runs.find((run) => run.command.includes('deploy'));
	return {
		deps,
		runs,
		logs,
		alchemy,
		deployAttempted: () => attempted,
		refused: () => refused
	};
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
			['network', `network ${PRODUCT.name}-previews`],
			['container', `container ${PRODUCT.name}-previews-proxy`]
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
			expect(moved.refused()).toBe(false);
		});

		const backend = (stage: string, day: number, slot?: string): HostObject[] => [
			{
				kind: 'container',
				name: `${PRODUCT.name}-${stage}-backend`,
				changedAt: `2026-12-${day}T08:18:33.913073299Z`,
				slot
			},
			{
				kind: 'volume',
				name: `${PRODUCT.name}-${stage}-backend-data`,
				changedAt: `2026-12-${day}T08:18:33Z`
			}
		];
		const web = (stage: string, day: number, slot?: string): HostObject[] => [
			{
				kind: 'service',
				name: `${PRODUCT.name}-${stage}-web`,
				changedAt: `2026-12-${day}T08:18:20.398512137Z`,
				slot
			},
			{ kind: 'image', name: `${PRODUCT.name}-${stage}-web:preview-32d1705c5ed1` }
		];
		const PROXY: HostObject = {
			kind: 'container',
			name: `${PRODUCT.name}-previews-proxy`,
			changedAt: '2026-12-01T08:18:33.913073299Z'
		};
		const others = (count: number) =>
			Array.from({ length: count }, (_, index) => `selfhost-pr-${index + 70}`);
		const whole = (stages: readonly string[]) =>
			stages.flatMap((stage, index) => [
				...backend(stage, 10, `slot-${index + 1}`),
				...web(stage, 20 - index, `slot-${index + 1}`)
			]);
		const { maxStages } = PRODUCT.preview;
		const onHost = (objects: readonly HostObject[]) => {
			const fake = entry(HOST);
			return { ...fake, deps: { ...fake.deps, engineObjects: () => objects } };
		};
		const start = (stage: string, deps: EntryDeps) => deploy(['--stage', stage], deps, sameOrigin);

		const address = ({ alchemy }: Pick<ReturnType<typeof entry>, 'alchemy'>) =>
			alchemy()?.env.DEPLOY_PREVIEW_SLOT;

		it('ends green without a deploy on a full host and lists the holders, oldest first', async () => {
			const full = onHost([PROXY, ...whole(others(maxStages))]);
			expect(await start('selfhost-pr-7', full.deps)).toBe(0);
			expect(
				[...full.logs.join('\n').matchAll(/selfhost-pr-7\d on slot-\d \([^)]+\)/g)].flat()
			).toEqual(
				others(maxStages)
					.map(
						(name, index) =>
							`${name} on slot-${index + 1} (last changed 2026-12-${20 - index}T08:18:20.398Z)`
					)
					.reverse()
			);
			expect(full.runs).toEqual([]);
			expect(full.deployAttempted()).toBe(false);
			expect(full.refused()).toBe(true);
		});

		it('gives a new stage the lowest free address', async () => {
			const empty = onHost([PROXY]);
			await start('selfhost-pr-7', empty.deps);
			expect(address(empty)).toBe('slot-1');
			const [first, second] = others(2) as [string, string];
			const gap = onHost([...whole([first]), ...backend(second, 12, 'slot-3')]);
			await start('selfhost-pr-7', gap.deps);
			expect(address(gap)).toBe('slot-2');
		});

		it('keeps the address of a stage while a lower one is free', async () => {
			const holder = onHost([
				...backend('selfhost-pr-7', 10, 'slot-3'),
				...web('selfhost-pr-7', 11, 'slot-3')
			]);
			await start('selfhost-pr-7', holder.deps);
			expect(address(holder)).toBe('slot-3');
		});

		it.each([
			['web service', web('selfhost-pr-70', 10, 'slot-1')],
			['backend container', backend('selfhost-pr-70', 10, 'slot-1')]
		])('leaves an address taken while only the %s of its holder is left', async (_case, left) => {
			const next = onHost(left);
			await start('selfhost-pr-7', next.deps);
			expect(address(next)).toBe('slot-2');
		});

		it('replaces an address that the environment names', async () => {
			const { deps, alchemy } = onHost(whole(others(1)));
			await start('selfhost-pr-7', {
				...deps,
				env: { ...deps.env, DEPLOY_PREVIEW_SLOT: 'slot-1' }
			});
			expect(address({ alchemy })).toBe('slot-2');
		});

		it('deploys a new stage below the cap, whatever else the engine runs', async () => {
			const { deps, runs } = onHost([
				PROXY,
				...whole(others(maxStages - 1)),
				...['preview-1', 'preview-10'].flatMap((name) => [...backend(name, 10), ...web(name, 10)])
			]);
			expect(await start('selfhost-pr-7', deps)).toBe(0);
			expect(runs).toHaveLength(1);
		});

		it('deploys an existing stage at the cap', async () => {
			const full = onHost(whole([...others(maxStages - 1), 'selfhost-pr-7']));
			expect(await start('selfhost-pr-7', full.deps)).toBe(0);
			expect(address(full)).toBe(`slot-${maxStages}`);
		});

		it('counts a stage without a web service, and deploys it again at the cap', async () => {
			const partial = [...whole(others(maxStages - 1)), ...backend('selfhost-pr-8', 21)];
			const retried = onHost(partial);
			expect(await start('selfhost-pr-8', retried.deps)).toBe(0);
			expect(retried.runs).toHaveLength(1);
			const added = onHost(partial);
			expect(await start('selfhost-pr-7', added.deps)).toBe(0);
			expect(added.logs.join('\n')).toContain('selfhost-pr-8 without an address');
			expect(added.runs).toEqual([]);
		});

		it('does not take a stage whose number starts with the same digits for the stage', async () => {
			const { deps, runs } = onHost(whole(others(maxStages)));
			expect(await start('selfhost-pr-7', deps)).toBe(0);
			expect(runs).toEqual([]);
		});

		it('caps no rehearsal stage', async () => {
			const { deps, runs } = onHost(whole(others(maxStages)));
			const rehearsal = { ...deps, env: { ...deps.env, DEPLOY_PREVIEW_SLOT: 'slot-1' } };
			expect(await start('preview-1', rehearsal)).toBe(0);
			expect(runs.map(({ env }) => env.DEPLOY_PREVIEW_SLOT)).toEqual(['slot-1']);
		});
	});

	it('makes no engine call for a stage on Cloudflare', async () => {
		const { deps, runs } = entry({});
		const engineCall = () => {
			throw new Error('A Cloudflare stage made an engine call.');
		};
		const cloudflare = { ...deps, engineHas: engineCall, engineObjects: engineCall };
		expect(await deploy(['--stage', 'pr-7'], cloudflare, sameOrigin)).toBe(0);
		expect(runs).toHaveLength(1);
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

	describe('of a promotion', () => {
		const [LIVE, FUNCTIONS] = ['a'.repeat(40), 'b'.repeat(40)];
		const promotion = (
			contained: readonly string[],
			live: LiveRelease | undefined = { web: LIVE, functions: FUNCTIONS },
			DEPLOY_COMPARED = `${LIVE} ${FUNCTIONS}`
		) => {
			const given = entry({ DEPLOY_PROMOTION: '1', DEPLOY_COMPARED }, undefined, async () => NEWER);
			const deps: EntryDeps = {
				...given.deps,
				liveRelease: async () => live,
				contains: async (commit, ancestor) => commit === SHA && contained.includes(ancestor)
			};
			return { ...given, start: () => deploy(['--stage', 'prod'], deps, sameOrigin) };
		};

		it('starts for a commit that contains both live commits, behind the tip of main', async () => {
			const { start, alchemy } = promotion([LIVE, FUNCTIONS]);
			expect(await start()).toBe(0);
			expect(alchemy()?.env.DEPLOY_SHA).toBe(SHA);
		});

		it.each([
			['web app', FUNCTIONS, LIVE],
			['functions', LIVE, FUNCTIONS]
		])('starts nothing and fails for one older than the live %s', async (_part, has, lacks) => {
			const { start, runs, logs, deployAttempted } = promotion([has]);
			expect(await start()).toBe(1);
			expect(runs).toEqual([]);
			expect(deployAttempted()).toBe(false);
			expect(logs.join('\n')).toContain(lacks);
		});

		it('starts nothing when another commit went live after the comparison', async () => {
			const { start, runs, logs, deployAttempted } = promotion([LIVE, FUNCTIONS], undefined, LIVE);
			expect(await start()).toBe(1);
			expect(runs).toEqual([]);
			expect(deployAttempted()).toBe(false);
			expect(logs.join('\n')).toContain(`${FUNCTIONS} went live after`);
			expect(logs.join('\n')).toContain('Start a new run');
		});

		it('starts again behind its own functions, and on a first deploy', async () => {
			const stopped = { web: LIVE, functions: SHA };
			expect(await promotion([LIVE, SHA], stopped, LIVE).start()).toBe(0);
			const first = entry({ DEPLOY_PROMOTION: '1', DEPLOY_COMPARED: 'none' });
			const deps = { ...first.deps, liveRelease: async () => undefined };
			expect(await deploy(['--stage', 'prod'], deps, sameOrigin)).toBe(0);
		});
	});

	it.each([
		['ahead', 0],
		['identical', 0],
		['behind', 1],
		['diverged', 1]
	])('reads the answer %s of the compare API as exit %d', async (status, exit) => {
		const fetched = spyOn(globalThis, 'fetch').mockImplementation((async (url: string) => {
			expect(url).toEndWith(`/compare/${'a'.repeat(40)}...${SHA}`);
			return Response.json({ status });
		}) as unknown as typeof fetch);
		try {
			const { deps } = entry({ DEPLOY_PROMOTION: '1', DEPLOY_COMPARED: 'a'.repeat(40) });
			const { contains } = processDeps({ GITHUB_REPOSITORY: 'owner/repo', GITHUB_TOKEN: 'token' });
			const liveRelease = async () => ({ web: 'a'.repeat(40), functions: undefined });
			expect(
				await deploy(['--stage', 'prod'], { ...deps, contains, liveRelease }, sameOrigin)
			).toBe(exit);
		} finally {
			fetched.mockRestore();
		}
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
		await expect(deploy(['--stage', 'shape'], deps, sameOrigin)).rejects.toThrow(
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
		expect(await deploy(['--stage', 'shape'], failedDeploy, sameOrigin)).toBe(1);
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
