// @vitest-environment node
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main, runDeploymentCli } from '../deploy';
import type { SpawnedCommand, SpawnRequest } from '../process/command-runner';
import {
	cliRequest,
	COMMIT,
	defaultReply,
	GENERATION,
	harness,
	PREVIEW_DEPLOY_KEY,
	previewEnv,
	productionEnv,
	quotaEnv,
	quotaFailure,
	SITE,
	type Reply
} from './__fixtures__/execution';
import { cliOutput } from './__fixtures__/preview-model';
import { settledChild as settled } from './__fixtures__/execution';
import { withCliSignals } from '../release/cli';
import { DeploymentError } from '../release/execution';

beforeEach(() => {
	vi.spyOn(console, 'log').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => {
			throw new Error('Unexpected network in deployment test');
		})
	);
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

const DEPLOY =
	'bun x convex deploy --preview-name current --cmd-url-env-var-name CONVEX_URL --cmd bun scripts/deploy/preview-guard.ts';
const EMAILS = 'bun run --filter @repo/emails build:emails';
const deploys = (events: string[]) =>
	events.filter((event) => event.startsWith('bun x convex deploy'));

describe('deployment pipeline', () => {
	it('gives the Confect preflight the directory of the backend sources', async () => {
		const h = harness();
		const roots: string[] = [];
		await main(h.execution, {
			...h.options,
			confectPreflight: async (root) => {
				roots.push(root);
				return { added: [], changed: [], removed: [] };
			}
		});
		expect(
			roots.map((root) =>
				['confect', 'convex/schema.ts'].every((path) => existsSync(join(root, path)))
			)
		).toEqual([true]);
	});
	it('preserves the entire production step order', async () => {
		const h = harness();
		await main(h.execution, h.options);
		expect(h.events).toEqual([
			'tolgee tag --filter-extracted --tag production --untag preview',
			'tolgee pull',
			'bunx convex env set CAPABILITY_PROFILE production --prod',
			'bunx convex env list --include-values --prod',
			EMAILS,
			'codegen',
			'bun x convex deploy',
			'bunx convex run --deployment-name preview-backend aiChat/activityMigration:start',
			'bunx convex run --deployment-name preview-backend organizations/provisioningMigration:start',
			'config',
			'bun run build'
		]);
		expect(h.writeConfig).toHaveBeenCalledWith(
			expect.objectContaining({ isPreview: false }),
			expect.objectContaining({
				PUBLIC_CONVEX_URL: 'https://preview-backend.eu-west-1.convex.cloud',
				PUBLIC_SITE_URL: productionEnv.SITE_URL
			})
		);
		expect(h.remove).not.toHaveBeenCalled();
	});
	it('preserves the entire preview step order, URLs, key selection and build secret stripping', async () => {
		const hostKey = process.env.CONVEX_DEPLOY_KEY;
		const h = harness({
			...previewEnv,
			CONVEX_DEPLOY_KEY: 'production-key',
			__VARLOCK_ENV: 'injected-manifest'
		});
		await main(h.execution, h.options);
		expect(h.events).toEqual([
			'tolgee tag --filter-extracted --tag preview',
			'tolgee pull',
			EMAILS,
			'codegen',
			'bunx convex dashboard --no-open --preview-name current',
			'git ls-remote origin refs/heads/current',
			DEPLOY,
			'bunx convex env set --deployment-name preview-backend CAPABILITY_PROFILE preview',
			`bunx convex env set --deployment-name preview-backend SITE_URL ${SITE}`,
			'bunx convex env list --include-values --deployment-name preview-backend',
			'bunx convex env list --include-values --deployment-name preview-backend',
			'bunx convex run --deployment-name preview-backend previewDev:ensurePreviewAdmin',
			'bunx convex run --deployment-name preview-backend aiChat/activityMigration:start',
			'bunx convex run --deployment-name preview-backend organizations/provisioningMigration:start',
			'config',
			'bun run build',
			'bunx convex env get PREVIEW_GENERATION --deployment-name preview-backend'
		]);
		const requests = h.spawn.mock.calls.map(([request]) => request);
		const build = requests.find(
			(request) => request.command === 'bun' && request.args.join(' ') === 'run build'
		);
		expect(build?.env).toMatchObject({
			CONVEX_DEPLOY_KEY: PREVIEW_DEPLOY_KEY,
			SITE_URL: SITE,
			PUBLIC_SITE_URL: SITE
		});
		expect(build?.env).not.toHaveProperty('__VARLOCK_ENV');
		expect(
			requests
				.filter((request) => cliRequest(request).args[0] === 'convex')
				.every((request) => request.env.CONVEX_DEPLOY_KEY === PREVIEW_DEPLOY_KEY)
		).toBe(true);
		expect(process.env.CONVEX_DEPLOY_KEY).toBe(hostKey);
		expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain('runtime-secret');
	});
	it('builds previews without the production PostHog configuration', async () => {
		const posthog = {
			PUBLIC_POSTHOG_API_KEY: 'phc_production',
			PUBLIC_POSTHOG_HOST: 'https://ingest.production.example.test',
			PUBLIC_POSTHOG_ALLOWED_HOSTS: 'example.test'
		};
		const buildEnvOf = async (env: NodeJS.ProcessEnv) => {
			const h = harness(env);
			await main(h.execution, h.options);
			return h.spawn.mock.calls.find(
				([request]) => request.command === 'bun' && request.args.join(' ') === 'run build'
			)?.[0].env;
		};

		expect(await buildEnvOf({ ...previewEnv, ...posthog })).toMatchObject({
			PUBLIC_POSTHOG_API_KEY: '',
			PUBLIC_POSTHOG_HOST: '',
			PUBLIC_POSTHOG_ALLOWED_HOSTS: ''
		});
		expect(await buildEnvOf({ ...productionEnv, ...posthog })).toMatchObject(posthog);
	});
	it('preserves development/unknown-platform branching and optional translation sync', async () => {
		const development = harness({
			VERCEL: '1',
			VERCEL_ENV: 'development',
			VERCEL_URL: 'development.example.test',
			TOLGEE_API_KEY: 'configured'
		});
		await main(development.execution, development.options);
		expect(development.events).toEqual([
			'tolgee pull',
			EMAILS,
			'codegen',
			'bun x convex deploy',
			'bunx convex run --deployment-name preview-backend aiChat/activityMigration:start',
			'bunx convex run --deployment-name preview-backend organizations/provisioningMigration:start',
			'config',
			'bun run build'
		]);
		const unknown = harness({ SITE_URL: 'https://production.example.test' });
		await main(unknown.execution, unknown.options);
		expect(unknown.events).toEqual([
			'bunx convex env set CAPABILITY_PROFILE production --prod',
			'bunx convex env list --include-values --prod',
			EMAILS,
			'codegen',
			'bun x convex deploy',
			'bunx convex run --deployment-name preview-backend aiChat/activityMigration:start',
			'bunx convex run --deployment-name preview-backend organizations/provisioningMigration:start',
			'config',
			'bun run build'
		]);
	});
	it('refuses a production deploy key on a preview before deploying', async () => {
		const h = harness({
			...previewEnv,
			CONVEX_PREVIEW_DEPLOY_KEY: undefined,
			CONVEX_DEPLOY_KEY: 'production-key'
		});
		await expect(main(h.execution, h.options)).rejects.toMatchObject({ code: 'configuration' });
		expect(h.events).toEqual([
			'tolgee tag --filter-extracted --tag preview',
			'tolgee pull',
			EMAILS,
			'codegen'
		]);
		expect(console.error).not.toHaveBeenCalled();
	});
	it('rejects conflicting production origins before any remote work', async () => {
		const h = harness({
			...productionEnv,
			PUBLIC_SITE_URL: 'https://one.example.com',
			SITE_URL: 'https://two.example.com'
		});
		await expect(main(h.execution, h.options)).rejects.toMatchObject({
			code: 'configuration',
			message: expect.stringMatching(/conflicts with SITE_URL/)
		});
		expect(h.events).toEqual([]);
		expect(h.writeConfig).not.toHaveBeenCalled();
	});
	it('propagates helper failures without logging or starting later steps', async () => {
		const h = harness(productionEnv, () => ({ exitCode: 7, stderr: 'provider-secret' }));
		await expect(main(h.execution, h.options)).rejects.toBeInstanceOf(DeploymentError);
		expect(h.spawn).toHaveBeenCalledTimes(1);
		expect(console.error).not.toHaveBeenCalled();
	});
	it('does not build when the activity migration preflight fails', async () => {
		const h = harness(productionEnv, (request) =>
			request.args.some((arg) => arg.startsWith('aiChat/activityMigration:'))
				? { exitCode: 1 }
				: defaultReply(request)
		);
		await expect(main(h.execution, h.options)).rejects.toThrow('preflight failed');
		expect(h.events).not.toContain('bun run build');
		expect(h.writeConfig).not.toHaveBeenCalled();
	});
	it('builds only after organization provisioning reads complete', async () => {
		vi.useFakeTimers();
		try {
			const provisioning = (status: () => string) => (request: SpawnRequest) =>
				request.args.some((arg) => arg.startsWith('organizations/provisioningMigration:'))
					? { stdout: JSON.stringify({ version: 1, status: status(), processed: 250 }) }
					: defaultReply(request);
			const running = harness(
				productionEnv,
				provisioning(() => 'running')
			);
			const refused = expect(main(running.execution, running.options)).rejects.toThrow(
				'Organization provisioning migration has not completed'
			);
			await vi.runAllTimersAsync();
			await refused;
			expect(running.events).not.toContain('bun run build');
			expect(running.writeConfig).not.toHaveBeenCalled();

			let polls = 0;
			const finishing = harness(
				productionEnv,
				provisioning(() => (++polls < 3 ? 'running' : 'complete'))
			);
			const built = main(finishing.execution, finishing.options);
			await vi.runAllTimersAsync();
			await built;
			expect(
				finishing.events.filter((event) => event.includes('organizations/provisioningMigration:'))
			).toEqual([
				'bunx convex run --deployment-name preview-backend organizations/provisioningMigration:start',
				'bunx convex run --deployment-name preview-backend organizations/provisioningMigration:status',
				'bunx convex run --deployment-name preview-backend organizations/provisioningMigration:status'
			]);
			expect(finishing.events.at(-1)).toBe('bun run build');
		} finally {
			vi.useRealTimers();
		}
	});
	it('reports once and sets the failure exit code at the entry boundary', async () => {
		const saved = process.exitCode ?? 0;
		try {
			process.exitCode = 0;
			const h = harness(productionEnv, () => ({ exitCode: 9, stderr: 'provider-secret' }));
			await runDeploymentCli(h.execution, h.options);
			expect(process.exitCode).toBe(1);
			expect(console.error).toHaveBeenCalledTimes(1);
			expect(console.error).toHaveBeenCalledWith(expect.stringContaining('Tolgee tagging failed'));
			expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('provider-secret');
		} finally {
			process.exitCode = saved;
		}
	});
	it('keeps the successful CLI exit code at zero and does not report an error', async () => {
		const saved = process.exitCode ?? 0;
		try {
			process.exitCode = 0;
			const h = harness();
			await runDeploymentCli(h.execution, h.options);
			expect(process.exitCode).toBe(0);
			expect(console.error).not.toHaveBeenCalled();
		} finally {
			process.exitCode = saved;
		}
	});
	it('releases signal handlers on both success and failure', async () => {
		const before = { int: process.listenerCount('SIGINT'), term: process.listenerCount('SIGTERM') };
		await withCliSignals(async (signal) => {
			expect(signal.aborted).toBe(false);
			expect(process.listenerCount('SIGTERM')).toBe(before.term + 1);
			const ownListener = process.listeners('SIGTERM').at(-1);
			ownListener?.('SIGTERM');
			expect(signal.aborted).toBe(true);
		});
		await expect(
			withCliSignals(async () => {
				throw new Error('fixture');
			})
		).rejects.toThrow('fixture');
		expect(process.listenerCount('SIGINT')).toBe(before.int);
		expect(process.listenerCount('SIGTERM')).toBe(before.term);
	});
});

describe('release gates around the push', () => {
	const push = 'bun x convex deploy';

	it('runs every preparation step before the push', async () => {
		const h = harness();
		await main(h.execution, h.options);
		const pushedAt = h.events.indexOf(push);
		const preparation = ['bunx convex env list --include-values --prod', EMAILS, 'codegen'];
		expect(pushedAt).toBeGreaterThan(-1);
		for (const step of preparation) {
			expect(h.events).toContain(step);
			expect(h.events.indexOf(step)).toBeLessThan(pushedAt);
		}
	});

	it('fails before the push when the email generation fails', async () => {
		const h = harness(productionEnv, (request) =>
			request.args.includes('build:emails') ? { exitCode: 1 } : defaultReply(request)
		);
		await expect(main(h.execution, h.options)).rejects.toMatchObject({
			code: 'command_failed',
			message: expect.stringContaining('Failed to generate the email templates.')
		});
		expect(h.events).toContain(EMAILS);
		expect(h.events.some((event) => event.startsWith(push))).toBe(false);
	});

	it('fails before the push when a generated input is missing', async () => {
		const h = harness();
		await expect(
			main(h.execution, {
				...h.options,
				exists: (path) =>
					!path.replaceAll('\\', '/').endsWith('/packages/emails/src/generated/index.ts')
			})
		).rejects.toMatchObject({
			code: 'configuration',
			message: expect.stringContaining('@repo/emails/src/generated/index.ts')
		});
		expect(h.events).toContain(EMAILS);
		expect(h.events.some((event) => event.startsWith(push))).toBe(false);
	});

	it('stops before the build when a gate after the push fails', async () => {
		const h = harness(previewEnv, (request) =>
			request.args[1] === 'env' && request.args[2] === 'list'
				? { stdout: `SITE_URL=${SITE}\nCAPABILITY_PROFILE=preview\n` }
				: defaultReply(request)
		);
		await expect(main(h.execution, h.options)).rejects.toMatchObject({
			code: 'configuration',
			message: expect.stringContaining('Missing required Convex environment variables')
		});
		expect(deploys(h.events)).toHaveLength(1);
		expect(h.events).not.toContain('bun run build');
		expect(h.writeConfig).not.toHaveBeenCalled();
	});
});

describe('quota recovery through the real exact-attempt runner', () => {
	it('prunes once, waits for propagation, then retries successfully', async () => {
		let attempts = 0;
		const h = harness(quotaEnv, (request) =>
			request.args[1] === 'deploy' && ++attempts === 1 ? quotaFailure : defaultReply(request)
		);
		await main(h.execution, h.options);
		expect(attempts).toBe(2);
		expect(h.remove).toHaveBeenCalledExactlyOnceWith(
			'management-secret',
			'old-1',
			expect.objectContaining({ timeoutMs: 900_000 })
		);
		const first = h.events.indexOf(DEPLOY);
		expect(h.events.slice(first, first + 9)).toEqual([
			DEPLOY,
			'git ls-remote origin refs/heads/current',
			'git ls-remote --heads origin',
			'list-previews',
			'delete:old-1',
			'wait:10000',
			'bunx convex dashboard --no-open --preview-name current',
			'git ls-remote origin refs/heads/current',
			DEPLOY
		]);
	});
	it('leaves the preview to a commit pushed before the prune', async () => {
		let reads = 0;
		const h = harness(quotaEnv, (request) =>
			request.args.at(-1) === 'refs/heads/current'
				? { stdout: `${++reads === 1 ? COMMIT : 'b'.repeat(40)}\trefs/heads/current\n` }
				: request.args[1] === 'deploy'
					? quotaFailure
					: defaultReply(request)
		);
		await expect(main(h.execution, h.options)).rejects.toMatchObject({ code: 'superseded' });
		expect(deploys(h.events)).toHaveLength(1);
		expect(h.list).not.toHaveBeenCalled();
		expect(h.remove).not.toHaveBeenCalled();
	});
	it('leaves the preview to a commit pushed during the wait', async () => {
		let moved = false;
		const h = harness(quotaEnv, (request) =>
			request.args.at(-1) === 'refs/heads/current'
				? { stdout: `${moved ? 'b'.repeat(40) : COMMIT}\trefs/heads/current\n` }
				: isDeploy(request)
					? quotaFailure
					: defaultReply(request)
		);
		h.sleep.mockImplementation(async (ms: number) => {
			h.events.push(`wait:${ms}`);
			moved = true;
		});
		await expect(main(h.execution, h.options)).rejects.toMatchObject({ code: 'superseded' });
		expect(deploys(h.events)).toHaveLength(1);
		expect(h.remove).toHaveBeenCalledExactlyOnceWith(
			'management-secret',
			'old-1',
			expect.objectContaining({ timeoutMs: 900_000 })
		);
	});
	it('exhausts exactly four total deployments and three individual deletions/delays', async () => {
		const h = harness(quotaEnv, (request) =>
			request.args[1] === 'deploy' ? quotaFailure : defaultReply(request)
		);
		await expect(main(h.execution, h.options)).rejects.toThrow('Convex deployment failed');
		expect(deploys(h.events)).toHaveLength(4);
		expect(h.list).toHaveBeenCalledTimes(3);
		expect(h.remove.mock.calls.map(([, name]) => name)).toEqual(['old-1', 'old-2', 'old-3']);
		expect(h.sleep).toHaveBeenCalledTimes(3);
		expect(h.events.filter((event) => event === 'git ls-remote --heads origin')).toHaveLength(3);
		expect(h.writeConfig).not.toHaveBeenCalled();
	});
	it('stops immediately on a non-quota propagation retry failure', async () => {
		let attempts = 0;
		const h = harness(quotaEnv, (request) =>
			request.args[1] === 'deploy'
				? ++attempts === 1
					? quotaFailure
					: { exitCode: 1, stderr: 'different failure' }
				: defaultReply(request)
		);
		await expect(main(h.execution, h.options)).rejects.toThrow('Convex deployment failed');
		expect(attempts).toBe(2);
		expect(h.remove).toHaveBeenCalledTimes(1);
		expect(h.sleep).toHaveBeenCalledTimes(1);
	});
	it.each(['production', 'missing-credentials', 'non-quota'] as const)(
		'does not recover %s failures',
		async (scenario) => {
			const env =
				scenario === 'production'
					? { ...quotaEnv, ...productionEnv, VERCEL: undefined }
					: scenario === 'missing-credentials'
						? previewEnv
						: quotaEnv;
			const h = harness(env, (request) =>
				request.args[1] === 'deploy'
					? scenario === 'non-quota'
						? { exitCode: 1, stderr: 'not quota' }
						: quotaFailure
					: defaultReply(request)
			);
			await expect(main(h.execution, h.options)).rejects.toThrow('Convex deployment failed');
			expect(h.events.filter((event) => event.startsWith('bun x convex deploy'))).toHaveLength(1);
			expect(h.remove).not.toHaveBeenCalled();
			expect(h.sleep).not.toHaveBeenCalled();
		}
	);
	it.each([{ exitCode: 1 }, { stdout: 'unparseable remote output' }])(
		'refuses to prune with an unknown live-branch snapshot: %j',
		async (remote) => {
			const h = harness(quotaEnv, (request) =>
				request.command === 'git'
					? remote
					: request.args[1] === 'deploy'
						? quotaFailure
						: defaultReply(request)
			);
			await expect(main(h.execution, h.options)).rejects.toMatchObject({ code: 'prune_blocked' });
			expect(h.remove).not.toHaveBeenCalled();
			expect(h.list).not.toHaveBeenCalled();
		}
	);
	it('never deletes when every candidate is live or explicitly protected', async () => {
		const h = harness(quotaEnv, (request) =>
			request.command === 'git'
				? { stdout: 'a'.repeat(40) + '\trefs/heads/closed-1\n' }
				: request.args[1] === 'deploy'
					? quotaFailure
					: defaultReply(request)
		);
		await expect(
			main(h.execution, {
				...h.options,
				recovery: { ...h.options.recovery, protectedDeployments: new Set(['old-2', 'old-3']) }
			})
		).rejects.toMatchObject({ code: 'prune_blocked' });
		expect(h.remove).not.toHaveBeenCalled();
	});
	it.each(['list', 'remove'] as const)(
		'does not repeat a failed %s operation',
		async (operation) => {
			const h = harness(quotaEnv, (request) =>
				request.args[1] === 'deploy' ? quotaFailure : defaultReply(request)
			);
			h[operation].mockRejectedValue(new DeploymentError('request_failed', 'management failed'));
			await expect(main(h.execution, h.options)).rejects.toThrow('management failed');
			expect(h[operation]).toHaveBeenCalledTimes(1);
			expect(h.sleep).not.toHaveBeenCalled();
			expect(h.events.filter((event) => event.startsWith('bun x convex deploy'))).toHaveLength(1);
		}
	);
	it('does not delete after cancellation during listing', async () => {
		const controller = new AbortController();
		const h = harness(
			quotaEnv,
			(request) => (request.args[1] === 'deploy' ? quotaFailure : defaultReply(request)),
			{ signal: controller.signal }
		);
		const originalList = h.list.getMockImplementation();
		h.list.mockImplementation(async () => {
			const previews = await originalList!();
			controller.abort();
			return previews;
		});
		await expect(main(h.execution, h.options)).rejects.toMatchObject({ code: 'aborted' });
		expect(h.remove).not.toHaveBeenCalled();
	});
	it('settles an aborted propagation delay without another deploy or deletion', async () => {
		const controller = new AbortController();
		const h = harness(
			quotaEnv,
			(request) => (request.args[1] === 'deploy' ? quotaFailure : defaultReply(request)),
			{ signal: controller.signal }
		);
		h.sleep.mockImplementation(async () => {
			controller.abort();
			const error = new Error('aborted');
			error.name = 'AbortError';
			throw error;
		});
		await expect(main(h.execution, h.options)).rejects.toMatchObject({ code: 'aborted' });
		expect(h.remove).toHaveBeenCalledTimes(1);
		expect(h.events.filter((event) => event.startsWith('bun x convex deploy'))).toHaveLength(1);
	});
});

const isDeploy = (request: SpawnRequest) => cliRequest(request).args[1] === 'deploy';
const isMarkerRead = (request: SpawnRequest) =>
	cliRequest(request).args[2] === 'get' && request.args.includes('PREVIEW_GENERATION');
const deployed = defaultReply({
	command: 'bunx',
	args: ['convex', 'deploy'],
	env: {},
	output: 'capture'
});
const GUARD_FAILED = cliOutput.cmdFailed('bun scripts/deploy/preview-guard.ts');
const refusal = {
	exitCode: 1,
	stderr: `preview-guard: refused (another build marked the preview)\n${GUARD_FAILED}`
};

/** Deploy replies in order; the last one repeats. */
function deploySequence(replies: Reply[], env: NodeJS.ProcessEnv = quotaEnv) {
	let index = 0;
	return harness(env, (request) =>
		isDeploy(request) ? replies[Math.min(index++, replies.length - 1)]! : defaultReply(request)
	);
}

/** A deploy child that prints its output and runs until the runner stops it. */
function runningChild(output: string): SpawnedCommand {
	const exit = Promise.withResolvers<{ exitCode: null; signal: NodeJS.Signals }>();
	return {
		stdout: (async function* () {
			yield '';
		})(),
		stderr: (async function* () {
			yield output;
			await exit.promise;
		})(),
		exited: exit.promise,
		kill: (signal) => {
			exit.resolve({ exitCode: null, signal });
			return true;
		},
		release: () => {}
	};
}

describe('the final check after the frontend build', () => {
	async function finish(reply: (count: number) => Reply, signal?: AbortSignal) {
		let reads = 0;
		const h = harness(
			previewEnv,
			(request) => (isMarkerRead(request) ? reply(++reads) : defaultReply(request)),
			{ signal }
		);
		const saved = process.exitCode ?? 0;
		process.exitCode = 0;
		try {
			await runDeploymentCli(h.execution, h.options);
			return { exitCode: process.exitCode, reads, events: h.events };
		} finally {
			process.exitCode = saved;
		}
	}
	const reported = () => vi.mocked(console.error).mock.calls.flat().join('\n');

	it('passes on the marker of the build generation', async () => {
		const result = await finish(() => cliOutput.value(GENERATION));
		expect(result.exitCode).toBe(0);
		expect(result.events.at(-1)).toBe(
			'bunx convex env get PREVIEW_GENERATION --deployment-name preview-backend'
		);
	});

	it.each([
		{ name: 'a deleted deployment', reply: cliOutput.deploymentNotFound('preview-backend') },
		{ name: 'a foreign marker', reply: cliOutput.value(`${'b'.repeat(40)} ${SITE}`) },
		{ name: 'an absent marker', reply: cliOutput.markerAbsent('preview-backend') }
	])('fails as superseded on $name', async ({ reply }) => {
		const result = await finish(() => reply);
		expect(result.exitCode).toBe(1);
		expect(reported()).toMatch(/^\[superseded\]/);
	});

	it('fails after three failed reads', async () => {
		const result = await finish(() => ({ exitCode: 1, stderr: 'network down' }));
		expect(result).toMatchObject({ exitCode: 1, reads: 3 });
		expect(reported()).toMatch(/^\[command_failed\]/);
	});

	it('keeps an abort an abort', async () => {
		const controller = new AbortController();
		const result = await finish(() => {
			controller.abort();
			return { exitCode: 1 };
		}, controller.signal);
		expect(result).toMatchObject({ exitCode: 1, reads: 1 });
		expect(reported()).toMatch(/^\[aborted\]/);
	});
});

describe('deploy executions', () => {
	it.each([
		'Environment variables have changed during push',
		'Schema was overwritten by another push.',
		'Schema or environment variables changed during push'
	])('starts a new attempt after the push collision "%s"', async (message) => {
		const h = deploySequence([{ exitCode: 1, stderr: `✖ ${message}` }, deployed], previewEnv);
		await main(h.execution, h.options);
		expect(deploys(h.events)).toHaveLength(2);
	});

	it('runs four executions and at most three prunes over mixed failures', async () => {
		const h = deploySequence([
			quotaFailure,
			{ exitCode: 1, stderr: '✖ Schema was overwritten by another push.' },
			refusal,
			quotaFailure
		]);
		await expect(main(h.execution, h.options)).rejects.toThrow('Convex deployment failed');
		expect(deploys(h.events)).toHaveLength(4);
		expect(h.remove).toHaveBeenCalledTimes(1);
		expect(h.sleep).toHaveBeenCalledTimes(1);
	});

	it('ends the build when retriable failures continue', async () => {
		const h = deploySequence([refusal, refusal, refusal, refusal, refusal, deployed]);
		await expect(main(h.execution, h.options)).rejects.toThrow('Convex deployment failed');
		expect(deploys(h.events)).toHaveLength(4);
	});

	it('starts a new attempt after a guard refusal', async () => {
		const h = deploySequence([refusal, deployed], previewEnv);
		await main(h.execution, h.options);
		expect(deploys(h.events)).toHaveLength(2);
	});

	it('ends the build on a guard failure without the refusal line', async () => {
		const h = deploySequence(
			[
				{
					exitCode: 1,
					stderr: `[command_failed] Could not read PREVIEW_GENERATION.\n${GUARD_FAILED}`
				}
			],
			previewEnv
		);
		await expect(main(h.execution, h.options)).rejects.toMatchObject({ code: 'command_failed' });
		expect(deploys(h.events)).toHaveLength(1);
	});

	it('ends the build on a signal, whatever the output holds', async () => {
		const h = deploySequence([
			{
				signal: 'SIGKILL',
				stderr: `${quotaFailure.stderr}\n${refusal.stderr}\n✖ Schema was overwritten by another push.`
			}
		]);
		await expect(main(h.execution, h.options)).rejects.toMatchObject({ code: 'command_failed' });
		expect(deploys(h.events)).toHaveLength(1);
		expect(h.list).not.toHaveBeenCalled();
		expect(h.remove).not.toHaveBeenCalled();
		expect(h.sleep).not.toHaveBeenCalled();
	});

	it.each([
		{ kind: 'aborted', controls: (controller: AbortController) => ({ signal: controller.signal }) },
		{ kind: 'timed_out', controls: () => ({ timeoutMs: 50 }) }
	])(
		'keeps an execution that is $kind with the refusal line stopped',
		async ({ kind, controls }) => {
			const controller = new AbortController();
			const h = harness(quotaEnv, defaultReply, controls(controller), {
				spawn: (request) => {
					h.events.push([request.command, ...request.args].join(' '));
					if (!isDeploy(request)) return settled(defaultReply(request));
					setTimeout(() => controller.abort(), 10);
					return runningChild(`${quotaFailure.stderr}\n${refusal.stderr}`);
				}
			});
			await expect(main(h.execution, h.options)).rejects.toMatchObject({ code: kind });
			expect(deploys(h.events)).toHaveLength(1);
			expect(h.remove).not.toHaveBeenCalled();
		}
	);

	it('starts no attempt after a spawn failure', async () => {
		const h = harness(
			quotaEnv,
			defaultReply,
			{},
			{
				spawn: (request) => {
					h.events.push([request.command, ...request.args].join(' '));
					if (isDeploy(request))
						throw Object.assign(new Error('spawn bunx ENOENT'), { code: 'ENOENT' });
					return settled(defaultReply(request));
				}
			}
		);
		await expect(main(h.execution, h.options)).rejects.toThrow('Convex deployment failed');
		expect(deploys(h.events)).toHaveLength(1);
	});
});

describe('the preview deploy key', () => {
	it.each([
		{ name: 'a missing key', key: undefined },
		{ name: 'a production key', key: 'prod:backend-1|token' },
		{ name: 'a development key', key: 'dev:backend-1|token' },
		{ name: 'a preview key with two fields', key: 'preview:team|token' },
		{ name: 'a preview key without a token', key: 'preview:team:project|' }
	])('rejects $name before any Convex command', async ({ key }) => {
		const h = harness({ ...previewEnv, CONVEX_PREVIEW_DEPLOY_KEY: key });
		await expect(main(h.execution, h.options)).rejects.toMatchObject({ code: 'configuration' });
		expect(h.events.filter((event) => /^(bunx|bun x) convex /.test(event))).toEqual([]);
	});

	it('keeps a preview build without a branch on the plain deploy', async () => {
		const h = harness({ ...previewEnv, VERCEL_GIT_COMMIT_REF: undefined });
		await main(h.execution, h.options);
		expect(deploys(h.events)).toEqual(['bun x convex deploy']);
		expect(h.events.some((event) => event.includes('dashboard'))).toBe(false);
	});

	it('blocks the prune of a preview build without a branch', async () => {
		const h = harness({ ...quotaEnv, VERCEL_GIT_COMMIT_REF: undefined }, (request) =>
			isDeploy(request) ? quotaFailure : defaultReply(request)
		);
		await expect(main(h.execution, h.options)).rejects.toMatchObject({ code: 'prune_blocked' });
		expect(h.remove).not.toHaveBeenCalled();
	});
});
