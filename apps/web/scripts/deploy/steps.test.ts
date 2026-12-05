import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRANCH_HEAD_COMMAND } from './branch-head';
import { detectPlatform, type PlatformContext } from './platform';
import { required } from '@repo/tooling/src/required.ts';
import {
	computeBuildEnv,
	deployConvex,
	prepareAiChatHistory,
	resolveDeploymentSiteOrigin,
	setProductionCapabilityProfile,
	setupPreviewEnv,
	validateConvexEnv,
	writeE2eConfig,
	type ConvexDeployment
} from './steps';
import {
	defaultReply,
	harness,
	NOW,
	previewEnv,
	productionEnv,
	quotaFailure
} from './__fixtures__/execution';

const deployment: ConvexDeployment = {
	urlSlug: 'curious-lark-703.eu-west-1',
	name: 'curious-lark-703'
};

describe('AI history migration preflight', () => {
	afterEach(() => vi.useRealTimers());
	it('uses the returned deployment target instead of the shell target', async () => {
		const h = harness({ CONVEX_DEPLOYMENT: 'dev:wrong-target' });
		await prepareAiChatHistory(deployment, h.execution);
		expect(h.events).toEqual([
			'bunx convex run --deployment-name curious-lark-703 aiChat/activityMigration:start'
		]);
	});
	it('rejects a missing target before executing any command', async () => {
		const h = harness();
		await expect(prepareAiChatHistory({ name: null, urlSlug: null }, h.execution)).rejects.toThrow(
			'requires the deployed'
		);
		expect(h.events).toEqual([]);
	});
	it.each([
		'not json',
		'null',
		'{"version":2,"status":"complete"}',
		'{"version":1,"status":"complete"}',
		'{"version":1,"status":"unknown"}'
	])('blocks a build on invalid progress %s', async (stdout) => {
		const h = harness({}, () => ({ stdout }));
		await expect(prepareAiChatHistory(deployment, h.execution)).rejects.toThrow(/progress/);
	});
	it('blocks a build on a command failure', async () => {
		const h = harness({}, () => ({ exitCode: 1 }));
		await expect(prepareAiChatHistory(deployment, h.execution)).rejects.toThrow('preflight failed');
	});
	it('waits for running progress, then accepts completion', async () => {
		vi.useFakeTimers();
		let calls = 0;
		const h = harness({}, () => ({
			stdout: JSON.stringify({
				version: 1,
				status: ++calls === 1 ? 'running' : 'complete',
				processed: 205
			})
		}));
		const pending = prepareAiChatHistory(deployment, h.execution);
		await vi.runAllTimersAsync();
		await pending;
		expect(h.events[1]).toBe(
			'bunx convex run --deployment-name curious-lark-703 aiChat/activityMigration:status'
		);
	});
	it('blocks a build when bounded polling cannot confirm completion', async () => {
		vi.useFakeTimers();
		const h = harness({}, () => ({
			stdout: JSON.stringify({ version: 1, status: 'running', processed: 100 })
		}));
		const result = expect(prepareAiChatHistory(deployment, h.execution)).rejects.toThrow(
			'has not completed'
		);
		await vi.runAllTimersAsync();
		await result;
		expect(h.events).toHaveLength(40);
	});
});

function makePlatform(overrides: Partial<PlatformContext> = {}): PlatformContext {
	return {
		platform: 'cloudflare',
		environment: 'production',
		deployUrl: null,
		gitRef: 'main',
		isPreview: false,
		siteUrl: 'https://myapp.example.workers.dev',
		siteUrlIsBranchAlias: false,
		...overrides
	};
}

describe('computeBuildEnv', () => {
	const savedPublicSiteUrl = process.env.PUBLIC_SITE_URL;
	const savedSiteUrl = process.env.SITE_URL;

	beforeEach(() => {
		delete process.env.PUBLIC_SITE_URL;
		delete process.env.SITE_URL;
	});

	afterEach(() => {
		if (savedPublicSiteUrl === undefined) delete process.env.PUBLIC_SITE_URL;
		else process.env.PUBLIC_SITE_URL = savedPublicSiteUrl;
		if (savedSiteUrl === undefined) delete process.env.SITE_URL;
		else process.env.SITE_URL = savedSiteUrl;
	});

	it('uses the stable platform origin for production', () => {
		const buildEnv = computeBuildEnv(makePlatform(), deployment);
		expect(buildEnv.PUBLIC_SITE_URL).toBe('https://myapp.example.workers.dev');
	});

	it('prefers an explicit PUBLIC_SITE_URL in production', () => {
		process.env.PUBLIC_SITE_URL = 'https://custom-domain.example.com/';
		const buildEnv = computeBuildEnv(makePlatform(), deployment);
		expect(buildEnv.PUBLIC_SITE_URL).toBe('https://custom-domain.example.com');
	});

	it('maps the compatible SITE_URL input to PUBLIC_SITE_URL', () => {
		process.env.SITE_URL = 'https://custom-domain.example.com/';
		const buildEnv = computeBuildEnv(makePlatform({ siteUrl: null }), deployment);
		expect(buildEnv.PUBLIC_SITE_URL).toBe('https://custom-domain.example.com');
	});

	it('rejects conflicting production origins', () => {
		process.env.PUBLIC_SITE_URL = 'https://one.example.com';
		process.env.SITE_URL = 'https://two.example.com';
		expect(() => computeBuildEnv(makePlatform(), deployment)).toThrow(/conflicts with SITE_URL/);
	});

	it('requires a derivable production origin', () => {
		expect(() => computeBuildEnv(makePlatform({ siteUrl: null }), deployment)).toThrow(
			/Production builds require/
		);
	});

	it('overrides inherited production origins for previews', () => {
		process.env.PUBLIC_SITE_URL = 'https://production.example.com';
		process.env.SITE_URL = 'https://production.example.com';
		const buildEnv = computeBuildEnv(
			makePlatform({
				environment: 'preview',
				isPreview: true,
				siteUrl: 'https://branch-myapp.example.workers.dev'
			}),
			deployment
		);
		expect(buildEnv.SITE_URL).toBe('https://branch-myapp.example.workers.dev');
		expect(buildEnv.PUBLIC_SITE_URL).toBe('https://branch-myapp.example.workers.dev');
	});

	it('requires a platform URL for previews', () => {
		expect(() =>
			computeBuildEnv(
				makePlatform({ environment: 'preview', isPreview: true, siteUrl: null }),
				deployment
			)
		).toThrow(/Preview builds require/);
	});
});

describe('preview E2E metadata', () => {
	afterEach(() => vi.restoreAllMocks());

	function written(env: NodeJS.ProcessEnv): Record<string, unknown> | undefined {
		vi.spyOn(fs, 'existsSync').mockReturnValue(true);
		vi.spyOn(fs, 'rmSync').mockImplementation(() => {});
		const write = vi.spyOn(fs, 'writeFileSync').mockImplementation(() => {});
		vi.spyOn(console, 'log').mockImplementation(() => {});
		const platform = detectPlatform(env);
		if (platform.isPreview) writeE2eConfig(platform, computeBuildEnv(platform, deployment, env));
		else writeE2eConfig(platform, { ...env, PUBLIC_CONVEX_URL: 'https://prod.convex.cloud' });
		const call = write.mock.calls.find(([path]) => String(path).endsWith('e2e-config.json'));
		return call && JSON.parse(String(call[1]));
	}

	it('records the Workers build that produced the preview', () => {
		expect(
			written({
				WORKERS_CI: '1',
				WORKERS_CI_BRANCH: 'feature',
				WORKERS_CI_COMMIT_SHA: 'a'.repeat(40),
				WORKERS_CI_BUILD_UUID: '7328cbfd-a523-4f33-ba5b-4382f4393713',
				WORKERS_NAME: 'myapp',
				WORKERS_SUBDOMAIN: 'example'
			})
		).toMatchObject({
			convexUrl: 'https://curious-lark-703.eu-west-1.convex.cloud',
			convexSiteUrl: 'https://curious-lark-703.eu-west-1.convex.site',
			sourceSha: 'a'.repeat(40),
			buildUuid: '7328cbfd-a523-4f33-ba5b-4382f4393713'
		});
	});

	it('keeps other preview providers valid without a Workers build UUID', () => {
		const config = written({
			VERCEL: '1',
			VERCEL_ENV: 'preview',
			VERCEL_URL: 'myapp-git-feature.vercel.app',
			VERCEL_GIT_COMMIT_SHA: 'b'.repeat(40),
			WORKERS_CI_BUILD_UUID: ''
		});
		expect(config).toMatchObject({
			convexUrl: 'https://curious-lark-703.eu-west-1.convex.cloud',
			sourceSha: 'b'.repeat(40)
		});
		expect(config).not.toHaveProperty('buildUuid');
	});

	it('writes no metadata for production builds', () => {
		expect(written({ WORKERS_CI: '1', WORKERS_CI_BRANCH: 'main' })).toBeUndefined();
	});

	it('removes a document a preview build left in the checkout from a production build', () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-config-'));
		const leftover = path.join(root, 'static/.well-known/e2e-config.json');
		fs.mkdirSync(path.dirname(leftover), { recursive: true });
		fs.writeFileSync(leftover, JSON.stringify({ sourceSha: 'a'.repeat(40) }));
		const cwd = process.cwd();
		process.chdir(root);
		try {
			writeE2eConfig(detectPlatform({ WORKERS_CI: '1', WORKERS_CI_BRANCH: 'main' }), {
				PUBLIC_CONVEX_URL: 'https://prod.convex.cloud'
			});
			expect(fs.existsSync(leftover)).toBe(false);
		} finally {
			process.chdir(cwd);
			fs.rmSync(root, { recursive: true, force: true });
		}
	});
});

describe('resolveDeploymentSiteOrigin', () => {
	it('ignores inherited production origins for a preview', () => {
		expect(
			resolveDeploymentSiteOrigin(
				makePlatform({
					isPreview: true,
					environment: 'preview',
					siteUrl: 'https://preview.example.com'
				}),
				{ PUBLIC_SITE_URL: 'not a url', SITE_URL: 'https://production.example.com' }
			)
		).toBe('https://preview.example.com');
	});
});

describe('deployment capability profile ownership', () => {
	it('scopes production profile setup and validation to the production deployment', async () => {
		const platform = makePlatform();
		const setup = harness();
		const validation = harness();

		await setProductionCapabilityProfile(platform, setup.execution);
		await validateConvexEnv(platform, undefined, validation.execution);

		expect(setup.spawn.mock.calls.map(([request]) => request.args)).toEqual([
			['convex', 'env', 'set', 'CAPABILITY_PROFILE', 'production', '--prod']
		]);
		expect(validation.spawn.mock.calls.map(([request]) => request.args)).toEqual([
			['convex', 'env', 'list', '--prod']
		]);
	});

	it('keeps preview profile setup deployment-scoped before validation and seeding', async () => {
		const h = harness();
		const platform = makePlatform({
			environment: 'preview',
			isPreview: true,
			siteUrl: 'https://preview.example.test'
		});

		await setupPreviewEnv(deployment, platform, h.execution);

		const commands = h.spawn.mock.calls.map(([request]) => request.args);
		expect(commands.slice(0, 2)).toEqual([
			[
				'convex',
				'env',
				'set',
				'--deployment-name',
				deployment.name,
				'CAPABILITY_PROFILE',
				'preview'
			],
			[
				'convex',
				'env',
				'set',
				'--deployment-name',
				deployment.name,
				'SITE_URL',
				'https://preview.example.test'
			]
		]);
		const reads = commands.slice(2, -1);
		expect(reads.length).toBeGreaterThan(0);
		for (const read of reads) {
			expect(read).toEqual(['convex', 'env', 'list', '--deployment-name', deployment.name]);
		}
		expect(commands.at(-1)).toEqual([
			'convex',
			'run',
			'--deployment-name',
			deployment.name,
			'previewDev:ensurePreviewAdmin'
		]);
	});
});

describe('deployConvex Cloudflare environment', () => {
	const vars = [
		'VERCEL',
		'NETLIFY',
		'CF_PAGES',
		'CF_PAGES_BRANCH',
		'WORKERS_CI',
		'WORKERS_CI_BRANCH',
		'PRODUCTION_BRANCH',
		'CONVEX_DEPLOY_KEY',
		'CONVEX_PREVIEW_DEPLOY_KEY'
	] as const;
	const saved: Record<string, string | undefined> = {};

	beforeEach(() => {
		for (const key of vars) {
			saved[key] = process.env[key];
			delete process.env[key];
		}
	});

	afterEach(() => {
		for (const key of vars) {
			if (saved[key] === undefined) delete process.env[key];
			else process.env[key] = saved[key];
		}
	});

	it.each([
		{
			name: 'Workers Builds',
			env: {
				CF_PAGES: '',
				CF_PAGES_BRANCH: '',
				WORKERS_CI: '1',
				WORKERS_CI_BRANCH: 'production'
			},
			branchKey: 'WORKERS_CI_BRANCH'
		},
		{
			name: 'Cloudflare Pages',
			env: {
				CF_PAGES: '1',
				CF_PAGES_BRANCH: 'production',
				WORKERS_CI: '',
				WORKERS_CI_BRANCH: ''
			},
			branchKey: 'CF_PAGES_BRANCH'
		}
	])(
		'passes a Convex-compatible custom production branch for $name',
		async ({ env, branchKey }) => {
			Object.assign(process.env, env, { PRODUCTION_BRANCH: 'production' });
			const platform = detectPlatform();
			expect(platform.environment).toBe('production');
			expect(platform.isPreview).toBe(false);

			const h = harness({ ...process.env });
			await deployConvex(platform, h.execution);

			expect(h.spawn).toHaveBeenCalledTimes(1);
			const request = h.spawn.mock.calls[0]![0];
			expect(request.command).toBe('bunx');
			expect(request.args).toEqual(['convex', 'deploy']);
			expect(request.env?.[branchKey]).toBe('main');
			expect(process.env[branchKey]).toBe('production');
		}
	);

	it.each([
		{
			name: 'Workers Builds without a branch',
			env: {
				CF_PAGES: '',
				CF_PAGES_BRANCH: '',
				WORKERS_CI: '1'
			},
			branchKey: 'WORKERS_CI_BRANCH'
		},
		{
			name: 'Cloudflare Pages with an empty branch',
			env: {
				CF_PAGES: '1',
				CF_PAGES_BRANCH: '',
				WORKERS_CI: '',
				WORKERS_CI_BRANCH: ''
			},
			branchKey: 'CF_PAGES_BRANCH'
		}
	])('keeps $name fail-closed for Convex', async ({ env, branchKey }) => {
		Object.assign(process.env, env, {
			PRODUCTION_BRANCH: 'production',
			CONVEX_DEPLOY_KEY: 'prod:key'
		});
		const platform = detectPlatform();
		expect(platform.gitRef).toBeNull();
		expect(platform.environment).toBe('production');
		expect(platform.isPreview).toBe(false);

		const h = harness({ ...process.env });
		await deployConvex(platform, h.execution);

		expect(h.spawn).toHaveBeenCalledTimes(1);
		const request = h.spawn.mock.calls[0]![0];
		expect(request.command).toBe('bunx');
		expect(request.args).toEqual(['convex', 'deploy']);
		expect(request.env?.[branchKey]).not.toBe('main');
		expect(process.env[branchKey]).not.toBe('main');
	});

	it.each([
		{
			name: 'Workers Builds',
			env: {
				CF_PAGES: '',
				CF_PAGES_BRANCH: '',
				WORKERS_CI: '1',
				WORKERS_CI_BRANCH: 'feature/workers'
			},
			branchKey: 'WORKERS_CI_BRANCH'
		},
		{
			name: 'Cloudflare Pages',
			env: {
				CF_PAGES: '1',
				CF_PAGES_BRANCH: 'feature/pages',
				WORKERS_CI: '',
				WORKERS_CI_BRANCH: ''
			},
			branchKey: 'CF_PAGES_BRANCH'
		}
	])('keeps $name preview branches non-production for Convex', async ({ env, branchKey }) => {
		Object.assign(process.env, env, {
			PRODUCTION_BRANCH: 'production',
			CONVEX_DEPLOY_KEY: 'prod:key',
			CONVEX_PREVIEW_DEPLOY_KEY: 'preview:key'
		});
		const originalBranch = process.env[branchKey];
		const platform = detectPlatform();
		expect(platform.environment).toBe('preview');
		expect(platform.isPreview).toBe(true);

		const h = harness({ ...process.env });
		await deployConvex(platform, h.execution);

		expect(h.spawn).toHaveBeenCalledTimes(1);
		const request = h.spawn.mock.calls[0]![0];
		expect(request.command).toBe('bunx');
		expect(request.args).toEqual(['convex', 'deploy', '--preview-create', originalBranch]);
		expect(request.env?.[branchKey]).toBe(originalBranch);
		expect(process.env[branchKey]).toBe(originalBranch);
	});
});

describe('deployment-key fallback in the invocation environment', () => {
	it.each([
		['prod:backend-123|fixture-key', 'backend-123'],
		['backend-123.eu-west-1|fixture-key', 'backend-123.eu-west-1'],
		['invalid-no-delimiter', null],
		['|fixture-key', null],
		['', null]
	])('preserves the existing fallback for %s', (key, slug) => {
		const env = { CONVEX_DEPLOY_KEY: key ?? '', __VARLOCK_ENV: 'manifest' };
		const result = computeBuildEnv(makePlatform(), { urlSlug: null, name: null }, env);
		expect(result.PUBLIC_CONVEX_URL).toBe(slug ? `https://${slug}.convex.cloud` : undefined);
		expect(result).not.toHaveProperty('__VARLOCK_ENV');
		expect(env.__VARLOCK_ENV).toBe('manifest');
	});
});

describe('concurrent preview builds of one branch', () => {
	const head = 'a'.repeat(40);
	const newer = 'b'.repeat(40);
	const older = 'c'.repeat(40);
	const env = {
		WORKERS_CI: '1',
		WORKERS_CI_BRANCH: 'current',
		WORKERS_CI_COMMIT_SHA: head,
		WORKERS_NAME: 'app',
		WORKERS_SUBDOMAIN: 'team',
		CONVEX_PREVIEW_DEPLOY_KEY: 'preview-key'
	};
	const rejoin = `bunx convex deploy --preview-name current --cmd ${BRANCH_HEAD_COMMAND}`;
	// What `convex deploy` prints after another `--preview-create` deleted its target.
	const replaced = {
		exitCode: 1,
		stderr:
			'✖ Error fetching POST  https://gone-1.eu-west-1.convex.cloud/api/get_config_hashes 404 Not Found'
	};
	const deploys = (events: string[]) => events.filter((event) => event.includes('convex deploy'));

	/**
	 * The origin head and the branch's Convex preview that concurrent builds
	 * share. A preview holds the commit whose code it runs. The fake CLI runs
	 * `--cmd` as the head check between its claim and its push.
	 */
	function sharedPreview(origin: string) {
		let created = 0;
		const state = {
			origin,
			preview: null as { name: string; code: string; siteUrl: string | null } | null
		};
		/** Another build's `--preview-create`. */
		const replace = (code: string, siteUrl: string | null = null) => {
			state.preview = { name: `preview-${++created}`, code, siteUrl };
		};
		/**
		 * One build whose own `--preview-create` lost its target to another build.
		 * `afterHeadCheck` runs once, after the head check that follows that loss.
		 */
		const build = (buildEnv: NodeJS.ProcessEnv, afterHeadCheck = () => {}) => {
			const commit =
				buildEnv.WORKERS_CI_COMMIT_SHA ||
				buildEnv.CF_PAGES_COMMIT_SHA ||
				buildEnv.VERCEL_GIT_COMMIT_SHA ||
				'';
			let lost = false;
			return harness(buildEnv, (request) => {
				const { args } = request;
				if (request.command === 'git') {
					const reply = { stdout: `${state.origin}\trefs/heads/current\n` };
					if (lost) {
						afterHeadCheck();
						afterHeadCheck = () => {};
					}
					return reply;
				}
				if (args.includes('--preview-create')) {
					lost = true;
					return replaced;
				}
				if (args.includes('--preview-name')) {
					if (!state.preview) replace(commit);
					const preview = state.preview!;
					if (args.includes('--cmd') && state.origin !== commit) {
						return { exitCode: 1, stderr: `'${BRANCH_HEAD_COMMAND}' failed` };
					}
					preview.code = commit;
					return { stdout: `Deployed to https://${preview.name}.eu-west-1.convex.cloud` };
				}
				const target = args[args.indexOf('--deployment-name') + 1];
				if (args.includes('env') && target !== state.preview?.name) return { exitCode: 1 };
				if (args.includes('set') && args.includes('SITE_URL')) {
					state.preview!.siteUrl = args.at(-1)!;
				}
				const reply = defaultReply(request);
				return args.includes('list')
					? {
							stdout: reply.stdout!.replace(/^SITE_URL=.*$/m, `SITE_URL=${state.preview?.siteUrl}`)
						}
					: reply;
			});
		};
		return { state, replace, build };
	}

	beforeEach(() => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
	});
	afterEach(() => vi.restoreAllMocks());

	it('deploys the branch head to the preview that replaced its own', async () => {
		let attempts = 0;
		const h = harness(env, (request) =>
			request.args[1] !== 'deploy'
				? defaultReply(request)
				: ++attempts === 1
					? replaced
					: { stderr: 'Deployed Convex functions to https://newer-2.eu-west-1.convex.cloud' }
		);

		await expect(deployConvex(detectPlatform(env), h.execution)).resolves.toEqual({
			name: 'newer-2',
			urlSlug: 'newer-2.eu-west-1'
		});
		expect(deploys(h.events)).toEqual(['bunx convex deploy --preview-create current', rejoin]);
	});

	it.each([
		{
			name: 'a newer commit became the branch head',
			buildEnv: env,
			// The check before `--preview-create`, then the one after the loss.
			remotes: [
				{ stdout: `${head}\trefs/heads/current\n` },
				{ stdout: `${newer}\trefs/heads/current\n` }
			]
		},
		{
			name: 'the build commit is unknown',
			buildEnv: { ...env, WORKERS_CI_COMMIT_SHA: '' },
			remotes: []
		},
		{ name: 'the branch head is unknown', buildEnv: env, remotes: [{ exitCode: 128 }] }
	])('leaves the other preview alone when $name', async ({ buildEnv, remotes }) => {
		let checks = 0;
		const h = harness(buildEnv, (request) =>
			request.command === 'git' && remotes.length
				? required(remotes[Math.min(checks++, remotes.length - 1)], 'git remote reply')
				: request.args[1] === 'deploy'
					? replaced
					: defaultReply(request)
		);

		await expect(deployConvex(detectPlatform(buildEnv), h.execution)).rejects.toThrow(
			'gone-1.eu-west-1.convex.cloud/api/get_config_hashes 404 Not Found'
		);
		expect(deploys(h.events)).toEqual(['bunx convex deploy --preview-create current']);
	});

	it('never pushes into the preview of a commit that lands after its head check', async () => {
		const shared = sharedPreview(head);
		shared.replace(older);
		const build = shared.build(env, () => {
			shared.state.origin = newer;
			shared.replace(newer);
		});

		await expect(deployConvex(detectPlatform(env), build.execution)).rejects.toThrow(
			`'${BRANCH_HEAD_COMMAND}' failed`
		);
		expect(shared.state.preview?.code).toBe(newer);
	});

	const vercel = { ...previewEnv, VERCEL_GIT_COMMIT_SHA: head };
	const pages = {
		CF_PAGES: '1',
		CF_PAGES_BRANCH: 'current',
		CF_PAGES_COMMIT_SHA: head,
		CONVEX_PREVIEW_DEPLOY_KEY: 'preview-key'
	};
	it.each([
		{ name: 'Workers preview alias', first: env, second: env, outcome: 'deployed' },
		{
			name: 'Vercel deployment URL',
			first: { ...vercel, VERCEL_URL: 'newer.vercel.app' },
			second: { ...vercel, VERCEL_URL: 'older.vercel.app' },
			outcome: 'failed'
		},
		{
			name: 'Pages deployment URL',
			first: { ...pages, CF_PAGES_URL: 'https://newer.app.pages.dev' },
			second: { ...pages, CF_PAGES_URL: 'https://older.app.pages.dev' },
			outcome: 'failed'
		},
		{
			name: 'Pages build without a deployment URL',
			first: { ...pages, WORKERS_NAME: 'app', WORKERS_SUBDOMAIN: 'team' },
			second: { ...pages, WORKERS_NAME: 'app', WORKERS_SUBDOMAIN: 'team' },
			outcome: 'failed'
		}
	])(
		'keeps the site URL of the build that replaced a same-commit preview on a $name',
		async ({ first, second, outcome }) => {
			const siteUrl = detectPlatform(first).siteUrl;
			const shared = sharedPreview(head);
			shared.replace(head, siteUrl);
			const build = shared.build(second);
			const platform = detectPlatform(second);

			const result = await deployConvex(platform, build.execution)
				.then((deployment) => setupPreviewEnv(deployment, platform, build.execution))
				.then(
					() => 'deployed',
					() => 'failed'
				);

			expect(result).toBe(outcome);
			expect(shared.state.preview?.siteUrl).toBe(siteUrl);
		}
	);

	it.each([
		{ name: 'Workers', buildEnv: env },
		{ name: 'Pages', buildEnv: pages },
		{ name: 'Vercel', buildEnv: vercel }
	])(
		'a late $name build of an older commit leaves the newer preview alone',
		async ({ buildEnv }) => {
			const h = harness(buildEnv, (request) =>
				request.command === 'git'
					? { stdout: `${newer}\trefs/heads/current\n` }
					: defaultReply(request)
			);

			await expect(deployConvex(detectPlatform(buildEnv), h.execution)).rejects.toMatchObject({
				code: 'superseded'
			});
			expect(deploys(h.events)).toEqual([]);
		}
	);

	it('leaves the preview to a commit pushed during quota recovery', async () => {
		const quotaWorkers = {
			...env,
			CONVEX_MANAGEMENT_TOKEN: 'management-secret',
			CONVEX_PROJECT_ID: 'project'
		};
		let checks = 0;
		const h = harness(quotaWorkers, (request) =>
			request.command === 'git' && request.args.includes('refs/heads/current')
				? { stdout: `${++checks === 1 ? head : newer}\trefs/heads/current\n` }
				: request.args[1] === 'deploy'
					? quotaFailure
					: defaultReply(request)
		);

		await expect(
			deployConvex(detectPlatform(quotaWorkers), h.execution, h.options.recovery)
		).rejects.toMatchObject({ code: 'superseded' });
		expect(deploys(h.events)).toEqual(['bunx convex deploy --preview-create current']);
	});

	const managed = {
		...env,
		CONVEX_MANAGEMENT_TOKEN: 'management-secret',
		CONVEX_PROJECT_ID: 'project'
	};
	const branchPreview = (name: string, createTime: number, previewIdentifier = 'current') => ({
		name,
		previewIdentifier,
		createTime,
		expiresAt: null,
		deploymentType: 'preview'
	});

	it.each([
		{ branch: 'current', preview: 'current', created: 'after', createTime: NOW + 1, deploys: [] },
		{
			branch: 'feature/login',
			preview: 'feature/login',
			created: 'after',
			createTime: NOW + 1,
			deploys: []
		},
		{
			branch: 'current',
			preview: 'current',
			created: 'before',
			createTime: NOW - 1,
			deploys: ['bunx convex deploy --preview-create current']
		},
		{
			branch: 'feature/login',
			preview: 'feature-login',
			created: 'after',
			createTime: NOW + 1,
			deploys: ['bunx convex deploy --preview-create feature/login']
		}
	])(
		'a build of $branch next to preview $preview created $created its start deploys $deploys',
		async ({ branch, preview, createTime, deploys: expected }) => {
			const branchEnv = { ...managed, WORKERS_CI_BRANCH: branch };
			const h = harness(branchEnv);
			h.list.mockResolvedValue([branchPreview('other-backend', createTime, preview)]);

			const deployed = deployConvex(detectPlatform(branchEnv), h.execution, h.options.recovery);
			await (expected.length
				? expect(deployed).resolves.toMatchObject({ name: 'preview-backend' })
				: expect(deployed).rejects.toMatchObject({ code: 'superseded' }));
			expect(deploys(h.events)).toEqual(expected);
		}
	);

	it('leaves the preview to a commit pushed while it listed the previews', async () => {
		let pushed = false;
		const h = harness(managed, (request) =>
			request.command === 'git'
				? { stdout: `${pushed ? newer : head}\trefs/heads/current\n` }
				: defaultReply(request)
		);
		h.list.mockImplementation(async () => {
			pushed = true;
			return [];
		});

		await expect(
			deployConvex(detectPlatform(managed), h.execution, h.options.recovery)
		).rejects.toMatchObject({ code: 'superseded' });
		expect(deploys(h.events)).toEqual([]);
	});

	it('leaves the preview to a build that claimed it during the quota wait', async () => {
		const h = harness(managed, (request) =>
			request.args[1] === 'deploy' ? quotaFailure : defaultReply(request)
		);
		const previews = await h.list();
		const claimed = previews.map((preview) =>
			preview.previewIdentifier === 'current'
				? { ...preview, name: 'other-backend', createTime: NOW + 1 }
				: preview
		);
		h.list.mockImplementation(async () =>
			h.events.some((event) => event.startsWith('wait:')) ? claimed : previews
		);

		await expect(
			deployConvex(detectPlatform(managed), h.execution, {
				...h.options.recovery,
				now: () => NOW + 60_000
			})
		).rejects.toMatchObject({ code: 'superseded' });
		expect(deploys(h.events)).toEqual(['bunx convex deploy --preview-create current']);
		expect(h.remove.mock.calls.map(([, name]) => name)).toEqual(['old-1']);
	});

	it('creates the preview when git cannot name the branch head', async () => {
		const h = harness(env, (request) =>
			request.command === 'git'
				? { exitCode: 128 }
				: request.args[1] === 'deploy'
					? { stdout: 'Deployed to https://fresh-1.eu-west-1.convex.cloud' }
					: defaultReply(request)
		);

		await expect(deployConvex(detectPlatform(env), h.execution)).resolves.toEqual({
			name: 'fresh-1',
			urlSlug: 'fresh-1.eu-west-1'
		});
		expect(deploys(h.events)).toEqual(['bunx convex deploy --preview-create current']);
	});

	it('stops after two replacements', async () => {
		const h = harness(env, (request) =>
			request.args[1] === 'deploy' ? replaced : defaultReply(request)
		);

		await expect(deployConvex(detectPlatform(env), h.execution)).rejects.toThrow(
			'Convex deployment failed'
		);
		expect(deploys(h.events)).toEqual([
			'bunx convex deploy --preview-create current',
			rejoin,
			rejoin
		]);
	});

	it.each([
		{ name: 'shows', buildEnv: env, shown: true },
		{ name: 'hides', buildEnv: productionEnv, shown: false }
	])('$name the masked CLI output of a failed deploy', async ({ buildEnv, shown }) => {
		const output = 'src/lib/convex/auth.ts:135:73 Error: Argument of type';
		const h = harness({ ...buildEnv, CONVEX_PREVIEW_DEPLOY_KEY: 'preview-key' }, (request) =>
			request.args[1] === 'deploy'
				? { exitCode: 1, stderr: `${output}\nkey preview-key` }
				: defaultReply(request)
		);

		const failure = deployConvex(detectPlatform(buildEnv), h.execution);
		await expect(failure).rejects.toMatchObject({
			message: shown ? expect.stringContaining(output) : expect.not.stringContaining(output)
		});
		await expect(failure).rejects.toMatchObject({
			message: expect.not.stringContaining('preview-key')
		});
	});
});
