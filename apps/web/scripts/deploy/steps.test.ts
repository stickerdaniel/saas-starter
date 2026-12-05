import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { detectPlatform, type PlatformContext } from './platform';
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
import { main } from '../deploy';
import type { SpawnRequest } from '../process/command-runner';
import {
	cliRequest,
	defaultReply,
	harness,
	PREVIEW_DEPLOY_KEY,
	previewEnv
} from './__fixtures__/execution';
import {
	BRANCH,
	cliOutput,
	previewModel,
	type Effect,
	type ModelBuild,
	type PreviewModel
} from './__fixtures__/preview-model';
import { readPreviewDeployment } from './prune-previews';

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
		'CONVEX_PREVIEW_DEPLOY_KEY',
		'WORKERS_NAME',
		'WORKERS_SUBDOMAIN'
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
			expect(request.command).toBe('bun');
			expect(request.args).toEqual(['x', 'convex', 'deploy']);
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
		expect(request.command).toBe('bun');
		expect(request.args).toEqual(['x', 'convex', 'deploy']);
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
			CONVEX_PREVIEW_DEPLOY_KEY: 'preview:team:project|preview-token',
			WORKERS_NAME: 'app',
			WORKERS_SUBDOMAIN: 'team'
		});
		const originalBranch = process.env[branchKey];
		const platform = detectPlatform();
		expect(platform.environment).toBe('preview');
		expect(platform.isPreview).toBe(true);

		const h = harness({ ...process.env });
		await deployConvex(platform, h.execution);

		const request = h.spawn.mock.calls.find(([{ args }]) => args[2] === 'deploy')![0];
		expect(request.args).toEqual([
			'x',
			'convex',
			'deploy',
			'--preview-name',
			originalBranch,
			'--cmd-url-env-var-name',
			'CONVEX_URL',
			'--cmd',
			'bun scripts/deploy/preview-guard.ts'
		]);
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
	const NEW = 'b'.repeat(40);
	const OLD = 'c'.repeat(40);
	const OLDER = 'd'.repeat(40);
	const workers = (commit?: string): NodeJS.ProcessEnv => ({
		WORKERS_CI: '1',
		WORKERS_CI_BRANCH: BRANCH,
		...(commit && { WORKERS_CI_COMMIT_SHA: commit }),
		WORKERS_NAME: 'app',
		WORKERS_SUBDOMAIN: 'team',
		CONVEX_PREVIEW_DEPLOY_KEY: PREVIEW_DEPLOY_KEY
	});
	const vercel = (commit: string, host: string): NodeJS.ProcessEnv => ({
		VERCEL: '1',
		VERCEL_ENV: 'preview',
		VERCEL_URL: host,
		VERCEL_GIT_COMMIT_REF: BRANCH,
		VERCEL_GIT_COMMIT_SHA: commit,
		CONVEX_PREVIEW_DEPLOY_KEY: PREVIEW_DEPLOY_KEY
	});
	const pages = (commit: string, url?: string): NodeJS.ProcessEnv => ({
		CF_PAGES: '1',
		CF_PAGES_BRANCH: BRANCH,
		CF_PAGES_COMMIT_SHA: commit,
		...(url ? { CF_PAGES_URL: url } : { WORKERS_NAME: 'app', WORKERS_SUBDOMAIN: 'team' }),
		CONVEX_PREVIEW_DEPLOY_KEY: PREVIEW_DEPLOY_KEY
	});
	const ALIAS = 'https://current-app.team.workers.dev';
	const marker = (commit: string, site = ALIAS) => `${commit} ${site}`;
	const READS = new Set<Effect>(['lookup', 'marker-read', 'pushed-read', 'head-read']);
	const seeded = (build: ModelBuild) =>
		build.events.some((event) => event.endsWith('previewDev:ensurePreviewAdmin'));
	const pushedBy = (model: PreviewModel, label: string) =>
		[...model.state.deployments.values()].filter((d) => d.pushedBy.includes(label));

	beforeEach(() => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		vi.spyOn(console, 'warn').mockImplementation(() => {});
	});
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	describe.each([
		{ start: 'no preview', seed: () => {} },
		{ start: 'an unmarked preview no push reached', seed: (m: PreviewModel) => m.create() }
	])('two Workers builds of one generation, from $start', ({ seed }) => {
		it('share one deployment wherever B is held while A runs to the end', async () => {
			const solo = previewModel(NEW);
			seed(solo);
			await solo.build('B', workers(NEW)).run();
			const points = solo.trace('B').flatMap((point) =>
				READS.has(point.effect)
					? [
							{ ...point, phase: 'before' as const },
							{ ...point, phase: 'after' as const }
						]
					: [{ ...point, phase: 'before' as const }]
			);
			expect(points.map(({ effect }) => effect)).toEqual(
				expect.arrayContaining(['lookup', 'claim', 'marker-write', 'push', 'setup'])
			);
			for (const { effect, occurrence, phase } of points) {
				const label = `B held ${phase} ${effect} #${occurrence}`;
				const m = previewModel(NEW);
				seed(m);
				const a = m.build('A', workers(NEW));
				const b = m.build('B', workers(NEW));
				const gate = m.hold('B', effect, { occurrence, phase });
				const second = b.run();
				await Promise.race([gate.reached, second.catch(() => {})]);
				const first = await a.run();
				gate.release();
				const shared = await second.catch((error: Error) => error);
				expect(shared, label).toEqual(first);
				expect([...a.removed(), ...b.removed()], label).toEqual([]);
				expect(m.liveCount(), label).toBe(1);
				expect(m.current()?.env.get('PREVIEW_GENERATION'), label).toBe(marker(NEW));
				expect([seeded(a), seeded(b)], label).toEqual([true, true]);
			}
		});
	});

	it('a later build of the same generation shares the finished preview', async () => {
		const m = previewModel(NEW);
		const first = await m.build('A', workers(NEW)).run();
		const b = m.build('B', workers(NEW));
		await expect(b.run()).resolves.toEqual(first);
		expect(b.removed()).toEqual([]);
	});

	it('a build shares a preview its generation marked and never pushed', async () => {
		const m = previewModel(NEW);
		m.create(marker(NEW));
		const b = m.build('B', workers(NEW));
		await expect(b.run()).resolves.toMatchObject({ name: 'preview-1' });
		expect(b.removed()).toEqual([]);
		expect(m.current()).toMatchObject({ name: 'preview-1', code: NEW, pushedBy: ['B'] });
	});

	it('a build of a new head commit replaces the preview of the old commit by name', async () => {
		const m = previewModel(NEW);
		m.create(marker(OLD), OLD);
		const b = m.build('N', workers(NEW));
		await expect(b.run()).resolves.toMatchObject({ name: 'preview-2' });
		expect(vi.mocked(b.management.remove).mock.calls).toEqual([
			[PREVIEW_DEPLOY_KEY, 'preview-1', b.execution]
		]);
		expect(b.management.list).not.toHaveBeenCalled();
		expect(m.current()?.code).toBe(NEW);
		expect(Object.fromEntries(m.current()!.env)).toMatchObject({
			PREVIEW_GENERATION: marker(NEW),
			SITE_URL: ALIAS
		});
	});

	it('an older build whose claim arrives after the head finished refuses that preview', async () => {
		const m = previewModel(OLD);
		const x = m.build('X', workers(OLD));
		const gate = m.hold('X', 'claim');
		const late = x.run();
		await gate.reached;
		m.state.origin = NEW;
		await m.build('N', workers(NEW)).run();
		gate.release();
		await expect(late).rejects.toMatchObject({ code: 'superseded' });
		expect(m.current()?.env.get('PREVIEW_GENERATION')).toBe(marker(NEW));
		expect(x.removed()).toEqual([]);
		expect(pushedBy(m, 'X')).toEqual([]);
	});

	it('an older build that claims after the newer commit reached origin writes no marker', async () => {
		const m = previewModel(OLD);
		const x = m.build('X', workers(OLD));
		const gate = m.hold('X', 'claim');
		const late = x.run();
		await gate.reached;
		m.state.origin = NEW;
		gate.release();
		await expect(late).rejects.toMatchObject({ code: 'superseded' });
		expect(m.current()?.env.has('PREVIEW_GENERATION')).toBe(false);
		expect(x.removed()).toEqual([]);
		expect(pushedBy(m, 'X')).toEqual([]);
	});

	describe('an older build whose marker write is held while the head adopts the preview', () => {
		async function start() {
			const m = previewModel(OLD);
			const x = m.build('X', workers(OLD));
			const write = m.hold('X', 'marker-write');
			const late = x.run();
			await write.reached;
			m.state.origin = NEW;
			return { m, x, write, late, n: m.build('N', workers(NEW)) };
		}

		it('released before the head re-reads its marker: the head replaces that preview', async () => {
			const { m, x, write, late, n } = await start();
			const reread = m.hold('N', 'marker-read', { occurrence: 3 });
			const head = n.run();
			await reread.reached;
			write.release();
			await expect(late).rejects.toMatchObject({ code: 'superseded' });
			reread.release();
			await expect(head).resolves.toMatchObject({ name: 'preview-2' });
			expect(n.removed()).toEqual(['preview-1']);
			expect(x.removed()).toEqual([]);
			expect(pushedBy(m, 'X')).toEqual([]);
			expect(m.current()?.env.get('PREVIEW_GENERATION')).toBe(marker(NEW));
		});

		it('released after the head finished: the older build still never pushes', async () => {
			const { m, x, write, late, n } = await start();
			await expect(n.run()).resolves.toMatchObject({ name: 'preview-1' });
			write.release();
			await expect(late).rejects.toMatchObject({ code: 'superseded' });
			expect(m.current()?.env.get('PREVIEW_GENERATION')).toBe(marker(OLD));
			expect(m.current()?.pushedBy).toEqual(['N']);
			expect(x.removed()).toEqual([]);
		});
	});

	it('an older build that observes the head preview deletes nothing', async () => {
		const m = previewModel(NEW);
		m.create(marker(NEW), NEW);
		const x = m.build('X', workers(OLD));
		await expect(x.run()).rejects.toMatchObject({ code: 'superseded' });
		expect(x.removed()).toEqual([]);
		expect(x.deploys()).toEqual([]);
	});

	it('a same-commit build for another site URL refuses a preview the other build marked during its claim', async () => {
		const m = previewModel(NEW);
		const a = m.build('A', vercel(NEW, 'a.vercel.app'));
		const b = m.build('B', vercel(NEW, 'b.vercel.app'));
		const gate = m.hold('B', 'claim');
		const late = b.run();
		await gate.reached;
		await a.run();
		gate.release();
		await expect(late).rejects.toMatchObject({ code: 'superseded' });
		expect([...a.removed(), ...b.removed()]).toEqual([]);
		expect(pushedBy(m, 'B')).toEqual([]);
		expect(Object.fromEntries(m.current()!.env)).toMatchObject({
			PREVIEW_GENERATION: marker(NEW, 'https://a.vercel.app'),
			SITE_URL: 'https://a.vercel.app'
		});
	});

	it('a late delete of an older build names only the preview it observed', async () => {
		const m = previewModel(OLD);
		m.create(marker(OLDER), OLDER);
		const x = m.build('X', workers(OLD));
		const gate = m.hold('X', 'delete');
		const late = x.run();
		await gate.reached;
		m.state.origin = NEW;
		await m.build('N', workers(NEW)).run();
		gate.release();
		await expect(late).rejects.toMatchObject({ code: 'superseded' });
		expect(x.removed()).toEqual(['preview-1']);
		expect(x.deploys()).toHaveLength(1);
		expect(m.current()).toMatchObject({ name: 'preview-2', pushedBy: ['N'] });
		expect(pushedBy(m, 'X')).toEqual([]);
	});

	it.each([
		{ point: 'after its guard', effect: 'push' as const },
		{ point: 'after its push and before setup', effect: 'setup' as const }
	])('an older build held $point loses the preview to the head', async ({ effect }) => {
		const m = previewModel(OLD);
		const x = m.build('X', workers(OLD));
		const gate = m.hold('X', effect);
		const late = x.run();
		await gate.reached;
		m.state.origin = NEW;
		await m.build('N', workers(NEW)).run();
		gate.release();
		await expect(late).rejects.toMatchObject({
			code: expect.stringMatching(/^(superseded|command_failed)$/)
		});
		expect(m.current()).toMatchObject({ name: 'preview-2', code: NEW, pushedBy: ['N'] });
		expect(m.current()?.env.get('PREVIEW_GENERATION')).toBe(marker(NEW));
	});

	describe('unmarked previews', () => {
		it('adopts one that no push reached', async () => {
			const m = previewModel(NEW);
			m.create();
			const b = m.build('B', workers(NEW));
			await expect(b.run()).resolves.toMatchObject({ name: 'preview-1' });
			expect(b.removed()).toEqual([]);
		});

		it('removes one that a push reached and that is still unmarked at the second read', async () => {
			const m = previewModel(NEW);
			m.create(undefined, OLD);
			const b = m.build('B', workers(NEW));
			await expect(b.run()).resolves.toMatchObject({ name: 'preview-2' });
			expect(b.removed()).toEqual(['preview-1']);
		});

		it.each([
			{ name: 'no push time', status: 200, push: {}, target: 'preview-1', removed: [] },
			{
				name: 'a null push time',
				status: 200,
				push: { lastDeployTime: null },
				target: 'preview-1',
				removed: []
			},
			{
				name: 'an integer push time',
				status: 200,
				push: { lastDeployTime: 1796466231990 },
				target: 'preview-2',
				removed: ['preview-1']
			},
			{ name: 'a 404', status: 404, push: {}, target: 'preview-1', removed: [] }
		])('acts on a pushed read with $name', async ({ status, push, target, removed }) => {
			vi.stubGlobal(
				'fetch',
				vi.fn(
					async () =>
						new Response(
							JSON.stringify({ name: 'preview-1', deploymentType: 'preview', ...push }),
							{
								status
							}
						)
				)
			);
			const m = previewModel(NEW);
			m.create(undefined, OLD);
			const b = m.build('B', workers(NEW));
			vi.mocked(b.management.read).mockImplementation(readPreviewDeployment);
			await expect(b.run()).resolves.toMatchObject({ name: target });
			expect(b.removed()).toEqual(removed);
		});

		it.each([
			{ name: 'another name', body: { name: 'other', deploymentType: 'preview' } },
			{ name: 'another type', body: { name: 'preview-1', deploymentType: 'prod' } },
			{
				name: 'a non-integer push time',
				body: { name: 'preview-1', deploymentType: 'preview', lastDeployTime: '1' }
			}
		])('ends the build on a pushed read with $name', async ({ body }) => {
			vi.stubGlobal(
				'fetch',
				vi.fn(async () => new Response(JSON.stringify(body)))
			);
			const m = previewModel(NEW);
			m.create(undefined, OLD);
			const b = m.build('B', workers(NEW));
			vi.mocked(b.management.read).mockImplementation(readPreviewDeployment);
			await expect(b.run()).rejects.toMatchObject({ code: 'request_failed' });
			expect(b.removed()).toEqual([]);
		});

		it.each([
			'not-a-generation',
			`${NEW} ${ALIAS} `,
			` ${NEW} ${ALIAS}`,
			`${NEW}\t${ALIAS}`,
			`${NEW} ${ALIAS}\n${NEW} ${ALIAS}`,
			`\u001b[31m${'c'.repeat(40)}\u001b[0m ${ALIAS}`,
			`${'c'.repeat(40)} \u0001${ALIAS}`,
			`${'c'.repeat(40)} ${ALIAS}\u0001`,
			`${'c'.repeat(40)} ${ALIAS}\r`
		])('ends the build on the malformed marker %j', async (marker) => {
			const m = previewModel(NEW);
			m.create(marker, OLD);
			const b = m.build('B', workers(NEW));
			await expect(b.run()).rejects.toMatchObject({ code: 'configuration' });
			expect(b.removed()).toEqual([]);
		});

		it('ends the build on an empty marker read', async () => {
			const h = harness({ ...workers(NEW) }, (request) =>
				request.args[1] === 'dashboard'
					? cliOutput.dashboard('preview-1')
					: request.args.includes('PREVIEW_GENERATION')
						? {}
						: defaultReply(request)
			);
			await expect(
				deployConvex(detectPlatform(workers(NEW)), h.execution, h.options.recovery)
			).rejects.toMatchObject({ code: 'command_failed' });
			expect(h.remove).not.toHaveBeenCalled();
			expect(h.events.some((event) => event.startsWith('bun x convex deploy'))).toBe(false);
		});
	});

	it('a same-commit build for another site URL replaces the finished preview once', async () => {
		const m = previewModel(NEW);
		await m.build('A', vercel(NEW, 'a.vercel.app')).run();
		const b = m.build('B', vercel(NEW, 'b.vercel.app'));
		await expect(b.run()).resolves.toMatchObject({ name: 'preview-2' });
		expect(b.removed()).toEqual(['preview-1']);
		expect(m.current()?.env.get('SITE_URL')).toBe('https://b.vercel.app');
	});

	it('two same-commit builds that adopt one preview end with the later marker', async () => {
		const m = previewModel(NEW);
		m.create();
		const a = m.build('A', vercel(NEW, 'a.vercel.app'));
		const b = m.build('B', vercel(NEW, 'b.vercel.app'));
		const aWrite = m.hold('A', 'marker-write');
		const aRun = a.run();
		await aWrite.reached;
		const bWrite = m.hold('B', 'marker-write');
		const bRun = b.run();
		await bWrite.reached;
		const aReread = m.hold('A', 'marker-read', { occurrence: 3 });
		aWrite.release();
		await aReread.reached;
		bWrite.release();
		await expect(bRun).resolves.toMatchObject({ name: 'preview-1' });
		aReread.release();
		await expect(aRun).rejects.toMatchObject({ code: 'superseded' });
		expect([...a.removed(), ...b.removed()]).toEqual([]);
		expect(Object.fromEntries(m.current()!.env)).toMatchObject({
			PREVIEW_GENERATION: marker(NEW, 'https://b.vercel.app'),
			SITE_URL: 'https://b.vercel.app'
		});
	});

	describe('head reads', () => {
		it.each([
			{
				name: 'git fails three times',
				setup: (m: PreviewModel) => (m.state.originFails = true),
				tries: 3
			},
			{ name: 'origin has no ref', setup: (m: PreviewModel) => (m.state.origin = null), tries: 1 }
		])('pass an unknown head when $name', async ({ setup, tries }) => {
			const m = previewModel(NEW);
			setup(m);
			const b = m.build('B', workers(NEW));
			await expect(b.run()).resolves.toMatchObject({ name: 'preview-1' });
			const reads = b.events.filter((event) => event.startsWith('git ls-remote origin'));
			expect(reads).toHaveLength(3 * tries);
		});

		it('a head that moves between the observation and the head read stops the build', async () => {
			const m = previewModel(OLD);
			m.create(marker(OLDER), OLDER);
			const x = m.build('X', workers(OLD));
			const gate = m.hold('X', 'head-read');
			const late = x.run();
			await gate.reached;
			m.state.origin = NEW;
			gate.release();
			await expect(late).rejects.toMatchObject({ code: 'superseded' });
			expect(x.removed()).toEqual([]);
		});
	});

	it('a build without a commit SHA keeps one generation for every attempt and the final check', async () => {
		const m = previewModel(NEW);
		const b = m.build('B', workers());
		const push = m.hold('B', 'push');
		const run = b.run();
		await push.reached;
		m.current()!.deleted = true;
		push.release();
		await expect(run).resolves.toMatchObject({ name: 'preview-2' });
		const generations = b.spawn.mock.calls
			.map(([request]) => request)
			.filter((request) => cliRequest(request).args[1] === 'deploy')
			.map((request) => request.env.DEPLOY_PREVIEW_GENERATION);
		expect(generations).toHaveLength(2);
		expect(new Set(generations).size).toBe(1);
		expect(m.current()?.env.get('PREVIEW_GENERATION')).toBe(generations[0]);
	});

	describe('platforms and targets', () => {
		it('Pages builds of one commit with their own URLs replace each other', async () => {
			const m = previewModel(NEW);
			await m.build('A', pages(NEW, 'https://a.app.pages.dev')).run();
			const b = m.build('B', pages(NEW, 'https://b.app.pages.dev'));
			await expect(b.run()).resolves.toMatchObject({ name: 'preview-2' });
			expect(b.removed()).toEqual(['preview-1']);
		});

		it('Pages builds without a deployment URL share the backend', async () => {
			const m = previewModel(NEW);
			const first = await m.build('A', pages(NEW)).run();
			const b = m.build('B', pages(NEW));
			await expect(b.run()).resolves.toEqual(first);
			expect(b.removed()).toEqual([]);
		});

		it('a fork preview without a ref on origin deploys', async () => {
			const m = previewModel(null);
			const b = m.build('F', { ...workers(NEW), WORKERS_CI_BRANCH: 'fork-pr-7' });
			await expect(b.run()).resolves.toMatchObject({ name: 'preview-1' });
		});

		it('sets up the named deployment and builds against its regional URL', async () => {
			const m = previewModel(NEW);
			const b = m.build('B', workers(NEW));
			const deployment = await b.run();
			expect(deployment).toMatchObject({ name: 'preview-1', urlSlug: 'preview-1.eu-west-1' });
			const platform = detectPlatform(workers(NEW));
			expect(computeBuildEnv(platform, deployment, workers(NEW))).toMatchObject({
				PUBLIC_CONVEX_URL: 'https://preview-1.eu-west-1.convex.cloud',
				PUBLIC_CONVEX_SITE_URL: 'https://preview-1.eu-west-1.convex.site'
			});
			const setup = b.events.filter(
				(event) => event.startsWith('bunx convex env set') || event.startsWith('bunx convex run')
			);
			expect(setup.every((event) => event.includes('--deployment-name preview-1 '))).toBe(true);
		});

		it('fails the guard without a refusal on a CONVEX_URL of another host', async () => {
			const m = previewModel(NEW);
			m.state.cmdUrl = (name) => `https://${name}.example.test`;
			const b = m.build('B', workers(NEW));
			await expect(b.run()).rejects.toMatchObject({ code: 'command_failed' });
			expect(b.deploys()).toHaveLength(1);
		});

		const deployed = (lines: string[]) => (request: SpawnRequest) =>
			request.args[1] === 'deploy' ? { stderr: lines.join('\n') } : defaultReply(request);
		it.each([
			{
				name: 'a second deployment name',
				lines: [
					'▌ └─ https://other-9.eu-west-1.convex.cloud',
					'✔ Deployed Convex functions to https://preview-backend.eu-west-1.convex.cloud'
				]
			},
			{
				name: 'the same name on another host',
				lines: [
					'▌ └─ https://preview-backend.convex.cloud',
					'✔ Deployed Convex functions to https://preview-backend.eu-west-1.convex.cloud'
				]
			},
			{ name: 'no success line', lines: ['▌ └─ https://preview-backend.eu-west-1.convex.cloud'] },
			{
				name: 'two success lines',
				lines: [
					'✔ Deployed Convex functions to https://preview-backend.eu-west-1.convex.cloud',
					'✔ Deployed Convex functions to https://other-9.eu-west-1.convex.cloud'
				]
			},
			{
				name: 'a malformed host',
				lines: ['✔ Deployed Convex functions to https://preview-backend.convex.cloud.example']
			}
		])('stops before setup when the deploy output holds $name', async ({ lines }) => {
			const h = harness(previewEnv, deployed(lines));
			await expect(main(h.execution, h.options)).rejects.toMatchObject({ code: 'configuration' });
			expect(h.events.filter((event) => event.includes('--deployment-name'))).toEqual([]);
		});

		it('takes the exact regional URL from the success line', async () => {
			const h = harness(
				previewEnv,
				deployed([
					'▌ └─ https://preview-backend.eu-west-1.convex.cloud',
					'✔ Deployed Convex functions to https://preview-backend.eu-west-1.convex.cloud'
				])
			);
			await main(h.execution, h.options);
			const build = h.spawn.mock.calls.find(
				([request]) => request.command === 'bun' && request.args[0] === 'run'
			);
			expect(build?.[0].env).toMatchObject({
				PUBLIC_CONVEX_URL: 'https://preview-backend.eu-west-1.convex.cloud',
				PUBLIC_CONVEX_SITE_URL: 'https://preview-backend.eu-west-1.convex.site'
			});
			expect(h.events).toContain(
				'bunx convex env get PREVIEW_GENERATION --deployment-name preview-backend'
			);
		});
	});
});
