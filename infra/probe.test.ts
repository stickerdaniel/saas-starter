import { afterAll, describe, expect, it, spyOn } from 'bun:test';
import {
	DOCKER_CHECKS,
	probe,
	processDeps,
	stateJson,
	type Check,
	type ProbeDeps,
	type ServiceState
} from './probe.ts';
import { PRODUCT } from './product.ts';

const SHA = 'c'.repeat(40);
const WORKER = `${PRODUCT.name}-shadow`;
const VERSION_ID = '7f8a1c52-0e3b-4c0d-9a51-3c2f1b6d9e40';
const ACCOUNT = '0123456789abcdef0123456789abcdef';
const CONVEX_URL = 'https://shadow-1.convex.cloud';
const CONVEX_SITE_URL = 'https://shadow-1.convex.site';
const RUNTIME_BINDINGS = ['AUTH_E2E_TEST_SECRET', 'PUBLIC_SITE_URL', 'VARLOCK_ENV'];

const ENV = {
	CLOUDFLARE_API_TOKEN: 'preview-zone-cloudflare-token',
	CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
	CONVEX_ACCESS_TOKEN: 'preview-zone-convex-team-token',
	CONVEX_DEPLOY_KEY: 'sentinel-convex-deploy-key',
	SENTRY_AUTH_TOKEN: 'sentinel-sentry-auth-token',
	WORKERS_SUBDOMAIN: 'zone',
	CONVEX_PROJECT_ID: '7'
};

interface Binding {
	readonly name: string;
	readonly type: string;
	readonly text?: string;
}

interface Stage {
	routes: Record<string, (port: number) => Response>;
	deployed: () => string;
	access?: { readonly id: string; readonly secret: string };
	bindings: Binding[];
	flags: string[];
	graph: { config: Record<string, { value: string; isSensitive: boolean }> };
}

const json = (body: unknown, init?: ResponseInit) => Response.json(body, init);
const discovery = (versionId = VERSION_ID, sourceSha = SHA) =>
	json({ sourceSha, convexUrl: CONVEX_URL, convexSiteUrl: CONVEX_SITE_URL, versionId });

function healthyStage(): Stage {
	return {
		deployed: () => VERSION_ID,
		routes: {
			'/_app/version.json': () => json({ version: SHA }),
			'/.well-known/e2e-config.json': () => discovery(),
			'/en': () =>
				new Response('<!doctype html><html lang="en"><head></head><body></body></html>', {
					headers: { 'content-type': 'text/html' }
				}),
			'/api/auth/ok': () => json({ ok: true }),
			'/_app/immutable/': () =>
				new Response('Not Found', { status: 404, headers: { 'cache-control': 'no-store' } })
		},
		bindings: [
			{ name: 'ASSETS', type: 'assets' },
			{ name: 'CF_VERSION_METADATA', type: 'version_metadata' },
			{ name: '__VARLOCK_ENV', type: 'secret_text' },
			{ name: 'AUTH_E2E_TEST_SECRET', type: 'secret_text' },
			{ name: 'PUBLIC_CONVEX_URL', type: 'plain_text', text: CONVEX_URL },
			{ name: 'PUBLIC_CONVEX_SITE_URL', type: 'plain_text', text: CONVEX_SITE_URL },
			{ name: 'PUBLIC_SITE_URL', type: 'plain_text', text: `https://${WORKER}.zone` },
			{ name: 'VARLOCK_ENV', type: 'plain_text', text: 'preview' },
			{ name: 'ALCHEMY_PHASE', type: 'plain_text', text: 'runtime' },
			{ name: 'ALCHEMY_WORKER_NAME', type: 'plain_text', text: WORKER },
			{ name: 'ALCHEMY_STACK_NAME', type: 'plain_text', text: 'SaasStarter' },
			{ name: 'ALCHEMY_STAGE', type: 'plain_text', text: 'shadow' },
			{ name: 'ALCHEMY_CLOUDFLARE_ACCOUNT_ID', type: 'plain_text', text: ACCOUNT }
		],
		flags: ['nodejs_compat', 'new_module_registry'],
		graph: {
			config: {
				VARLOCK_ENV: { value: 'preview', isSensitive: false },
				PUBLIC_CONVEX_URL: { value: CONVEX_URL, isSensitive: false },
				AUTH_E2E_TEST_SECRET: { value: 'e2e-test-secret', isSensitive: true }
			}
		}
	};
}

const servers: Array<{ stop: (force: boolean) => void }> = [];
afterAll(() => {
	for (const server of servers) server.stop(true);
});

function serve(stage: Stage) {
	const server = Bun.serve({
		port: 0,
		fetch(request, server) {
			const { pathname } = new URL(request.url);
			const script = `/client/v4/accounts/${ACCOUNT}/workers/scripts/${WORKER}`;
			const api: Record<string, () => unknown> = {
				[`${script}/settings`]: () => ({
					bindings: stage.bindings,
					compatibility_date: '2026-03-31',
					compatibility_flags: stage.flags
				}),
				[`${script}/deployments`]: () => ({
					deployments: [
						{
							source: 'api',
							strategy: 'percentage',
							versions: [{ version_id: stage.deployed(), percentage: 100 }]
						},
						{
							source: 'api',
							strategy: 'percentage',
							versions: [{ version_id: 'previous-version', percentage: 100 }]
						}
					]
				})
			};
			if (api[pathname])
				return request.headers.get('authorization') === `Bearer ${ENV.CLOUDFLARE_API_TOKEN}`
					? json({ success: true, errors: [], messages: [], result: api[pathname]() })
					: json({ success: false, errors: [{ code: 10000 }] }, { status: 403 });
			if (
				stage.access &&
				(request.headers.get('cf-access-client-id') !== stage.access.id ||
					request.headers.get('cf-access-client-secret') !== stage.access.secret)
			)
				return new Response('Forbidden', {
					status: 403,
					headers: { 'content-type': 'text/plain' }
				});
			const route =
				stage.routes[pathname] ??
				(pathname.startsWith('/_app/immutable/') ? stage.routes['/_app/immutable/'] : undefined);
			return route
				? route(server.requestIP(request)?.port ?? 0)
				: new Response('Not Found', { status: 404 });
		}
	});
	servers.push(server);
	return server.url.origin;
}

async function run(
	stage: Stage,
	extraArgs: readonly string[] = [],
	env: Record<string, string> = ENV
) {
	const origin = serve(stage);
	let now = 0;
	const deps: ProbeDeps = {
		env,
		fetch: (url, init) => fetch(url, init),
		readState: async (path, reveal) => {
			if (path === 'SaasStarter/shadow/output')
				return {
					siteUrl: origin,
					workerUrl: origin,
					convexUrl: CONVEX_URL,
					convexSiteUrl: CONVEX_SITE_URL,
					sha: SHA
				};
			if (path === 'SaasStarter/shadow/Web') {
				const graph = JSON.stringify(stage.graph);
				return {
					fqn: 'Web',
					status: 'created',
					props: {
						name: WORKER,
						env: {
							PUBLIC_CONVEX_URL: CONVEX_URL,
							__VARLOCK_ENV: { __redacted__: reveal ? graph : '<redacted>' }
						}
					},
					bindings: []
				};
			}
			throw new Error(`${path}: path does not exist`);
		},
		runtimeBindingNames: () => RUNTIME_BINDINGS,
		service: async () => {
			throw new Error('A Cloudflare stage has no Docker service.');
		},
		cloudflareApi: `${origin}/client/v4`,
		routeWait: { deadlineMs: 200_000, intervalMs: 20_000, stableMs: 60_000 },
		sleep: async (ms) => {
			now += ms;
		},
		now: () => now
	};
	const result = await probe(['--stage', 'shadow', '--sha', SHA, ...extraArgs], deps);
	const failed = result.findings.filter((finding) => finding.failure !== undefined);
	const text = JSON.stringify(result.findings);
	for (const value of Object.values(env).filter((value) => value.length > 8))
		expect(text).not.toContain(value);
	return { ...result, failed, elapsedMs: now };
}

const unrouted = () =>
	new Response('Not Found', {
		status: 404,
		headers: { 'content-type': 'text/html; charset=UTF-8' }
	});

function stallFirst(stage: Stage, pathname: string, misses: number) {
	const route = stage.routes[pathname] ?? unrouted;
	stage.routes[pathname] = (port) => (misses-- > 0 ? unrouted() : route(port));
}

describe('shadow stage probe', () => {
	it('passes a healthy stage and hands the stack output to the E2E suite', async () => {
		const { failed, outputs, versionId } = await run(healthyStage());
		expect(failed).toEqual([]);
		expect(outputs).toMatchObject({ convexUrl: CONVEX_URL });
		expect(versionId).toBe(VERSION_ID);
	});

	it('waits while Cloudflare still lists the previous deployment', async () => {
		const listed = ['previous-version', 'previous-version'];
		const stage = { ...healthyStage(), deployed: () => listed.shift() ?? VERSION_ID };
		const { failed, versionId } = await run(stage);
		expect(failed).toEqual([]);
		expect(listed).toEqual([]);
		expect(versionId).toBe(VERSION_ID);
	});

	it('fails a previous Worker that Cloudflare still lists as deployed', async () => {
		const stage = { ...healthyStage(), deployed: () => 'previous-version' };
		const previous = 'd'.repeat(40);
		stage.routes['/.well-known/e2e-config.json'] = () => discovery('previous-version', previous);
		expect((await run(stage)).failed).toEqual([
			{ check: 'version id', failure: `runs ${previous}, expected ${SHA}` }
		]);
	});

	it('reaches an Access-protected stage with the service token the environment holds', async () => {
		const access = { id: 'access-client-id.access', secret: 'access-client-secret-4b1f' };
		const stage = { ...healthyStage(), access };

		expect((await run(stage)).failed.map(({ check }) => check)).toEqual([
			'version file',
			'version id',
			'landing page',
			'auth health',
			'missing asset'
		]);
		const env = { ...ENV, CF_ACCESS_CLIENT_ID: access.id, CF_ACCESS_CLIENT_SECRET: access.secret };
		expect((await run(stage, [], env)).failed).toEqual([]);
	});

	it('passes the version id only after a stable streak on new connections', async () => {
		const stage = healthyStage();
		const versions = [VERSION_ID, 'previous-version'];
		const ports: number[] = [];
		stage.routes['/.well-known/e2e-config.json'] = (port) => {
			ports.push(port);
			return discovery(versions.shift());
		};
		const { failed, elapsedMs } = await run(stage);
		expect(failed).toEqual([]);
		expect(versions).toEqual([]);
		expect(elapsedMs).toBeGreaterThanOrEqual(40_000 + 60_000);
		expect(new Set(ports).size).toBe(ports.length);
	});

	it('fails a stage that keeps alternating with the last mismatch at the deadline', async () => {
		const stage = healthyStage();
		let reads = 0;
		stage.routes['/.well-known/e2e-config.json'] = () =>
			discovery(reads++ % 2 === 0 ? VERSION_ID : 'previous-version');
		const { failed, elapsedMs } = await run(stage);
		expect(failed).toEqual([
			{ check: 'version id', failure: `serves previous-version, deployed ${VERSION_ID}` }
		]);
		expect(elapsedMs).toBeGreaterThanOrEqual(180_000);
	});

	it('waits for both the version file and discovery through a cold rollout', async () => {
		const stage = healthyStage();
		const versions = ['d'.repeat(40), SHA];
		const responses = [new Response(null, { status: 503 }), discovery()];
		stage.routes['/_app/version.json'] = () => json({ version: versions.shift() ?? SHA });
		stage.routes['/.well-known/e2e-config.json'] = () => responses.shift() ?? discovery();
		expect((await run(stage)).failed).toEqual([]);
		expect(versions).toEqual([]);
		expect(responses).toEqual([]);
	});

	it('passes once /en and /api/auth/ok are reachable after a fresh create', async () => {
		const stage = healthyStage();
		stallFirst(stage, '/en', 2);
		stallFirst(stage, '/api/auth/ok', 2);
		expect((await run(stage)).failed).toEqual([]);
	});

	it('reports the final route failure when no full retry interval remains', async () => {
		const stage = healthyStage();
		const responses = [
			new Response(null, { status: 500, headers: { 'content-type': 'text/plain' } })
		];
		stage.routes['/en'] = () => responses.shift() ?? unrouted();
		const { failed, elapsedMs } = await run(stage);
		expect(failed).toEqual([
			{ check: 'landing page', failure: 'answered 404 with text/html; charset=UTF-8' }
		]);
		expect(elapsedMs).toBeGreaterThanOrEqual(180_000);
	});

	const faults: Array<[Check, string, (stage: Stage) => void, RegExp]> = [
		[
			'version file',
			'serves another commit',
			(stage) => (stage.routes['/_app/version.json'] = () => json({ version: 'd'.repeat(40) })),
			/serves d{40}, expected c{40}/
		],
		[
			'version id',
			'keeps serving the previous version',
			(stage) =>
				(stage.routes['/.well-known/e2e-config.json'] = () => discovery('previous-version')),
			/serves previous-version/
		],
		[
			'landing page',
			'fails to render /en',
			(stage) =>
				(stage.routes['/en'] = () =>
					new Response('<!doctype html><html lang="en"><body>Internal Error</body></html>', {
						status: 500,
						headers: { 'content-type': 'text/html' }
					})),
			/answered 500 with text\/html/
		],
		[
			'auth health',
			'has no auth route',
			(stage) => delete stage.routes['/api/auth/ok'],
			/answered 404/
		],
		[
			'missing asset',
			'caches a missing immutable asset',
			(stage) =>
				(stage.routes['/_app/immutable/'] = () =>
					new Response('Not Found', {
						status: 404,
						headers: { 'cache-control': 'public, max-age=31536000, immutable' }
					})),
			/cache-control public, max-age=31536000, immutable/
		],
		[
			'binding names',
			'lacks the configured auth binding',
			(stage) => (stage.bindings = stage.bindings.filter((b) => b.name !== 'AUTH_E2E_TEST_SECRET')),
			/missing AUTH_E2E_TEST_SECRET/
		],
		[
			'missing asset',
			'returns a server error for a missing immutable asset',
			(stage) =>
				(stage.routes['/_app/immutable/'] = () =>
					new Response(null, { status: 503, headers: { 'cache-control': 'no-store' } })),
			/answered 503/
		],
		[
			'binding names',
			'binds a deploy credential',
			(stage) => stage.bindings.push({ name: 'CONVEX_DEPLOY_KEY', type: 'secret_text' }),
			/unexpected CONVEX_DEPLOY_KEY/
		],
		[
			'binding names',
			'lacks the version metadata binding',
			(stage) => (stage.bindings = stage.bindings.filter((b) => b.name !== 'CF_VERSION_METADATA')),
			/missing CF_VERSION_METADATA/
		],
		[
			'compatibility flags',
			'runs without the new module registry',
			(stage) => (stage.flags = ['nodejs_compat']),
			/^missing new_module_registry$/
		],
		[
			'graph credentials',
			'carries a sentinel credential in the graph',
			(stage) =>
				(stage.graph.config.CONVEX_DEPLOY_KEY = {
					value: ENV.CONVEX_DEPLOY_KEY,
					isSensitive: true
				}),
			/holds the value of CONVEX_DEPLOY_KEY/
		]
	];

	it('passes a tolerated extra binding and reports its name', async () => {
		const stage = healthyStage();
		stage.bindings.push({ name: 'REHEARSAL_SECRET', type: 'secret_text' });
		const { failed, tolerated } = await run(stage, [
			'--tolerate-binding',
			'REHEARSAL_SECRET',
			'--tolerate-binding',
			'CONVEX_DEPLOY_KEY'
		]);
		expect(failed).toEqual([]);
		expect(tolerated).toEqual(['REHEARSAL_SECRET']);
	});

	it('still fails an extra binding outside the tolerated names', async () => {
		const stage = healthyStage();
		stage.bindings.push(
			{ name: 'REHEARSAL_SECRET', type: 'secret_text' },
			{ name: 'CONVEX_MANAGEMENT_TOKEN', type: 'secret_text' }
		);
		const { failed } = await run(stage, ['--tolerate-binding', 'REHEARSAL_SECRET']);
		expect(failed).toEqual([
			{ check: 'binding names', failure: 'unexpected CONVEX_MANAGEMENT_TOKEN' }
		]);
	});

	it.each(faults)('fails %s when the stage %s', async (check, _case, plant, message) => {
		const stage = healthyStage();
		plant(stage);
		const { failed } = await run(stage);
		expect(failed.map((finding) => finding.check)).toEqual([check]);
		expect(failed[0]?.failure).toMatch(message);
	});
});

const CLI_LOGGER = `
import * as Effect from 'effect/Effect';
import * as Console from 'effect/Console';
import { ConsoleLogLive } from './node_modules/alchemy/src/Cli/GlobalLog.ts';
import { captureStdoutAround } from './node_modules/alchemy/src/Cli/JsonConsole.ts';
const log = Effect.logInfo('Cloudflare: using environment variables\\nsecond line').pipe(
	Effect.annotateLogs('detail', 'annotation')
);
await Effect.runPromise(
	captureStdoutAround(Effect.andThen(log, Console.log(JSON.stringify({ versionId: 'v1' }, null, 2)))).pipe(
		Effect.provide(ConsoleLogLive)
	)
);
`;

describe('alchemy state read output', () => {
	it.each([
		['json', '0'],
		['pretty', '3']
	])('reads the JSON under ALCHEMY_LOG_FORMAT=%s and FORCE_COLOR=%s', async (format, color) => {
		const spawn = Bun.spawn;
		const cli = spyOn(Bun, 'spawn').mockImplementation(((
			_: unknown,
			options: Parameters<typeof spawn>[1]
		) => spawn([process.execPath, '-e', CLI_LOGGER], options)) as typeof Bun.spawn);
		try {
			const ambient = {
				...process.env,
				ALCHEMY_LOG_FORMAT: format,
				ALCHEMY_LOG_LEVEL: 'debug',
				FORCE_COLOR: color
			};
			expect(await processDeps(ambient).readState('SaasStarter/shadow/Web', true)).toEqual({
				versionId: 'v1'
			});
		} finally {
			cli.mockRestore();
		}
	});

	it('rejects output with a log line before the JSON', () => {
		expect(() =>
			stateJson('SaasStarter/shadow/output', '[16:44:17.374] INFO: Cloudflare\nnull\n')
		).toThrow('alchemy state read SaasStarter/shadow/output printed no JSON.');
	});
});

describe('Docker stage probe', () => {
	const IMAGE = 'saas-starter-selfhost-web-web:preview';
	const healthyService = (): ServiceState => ({
		image: `${IMAGE}@sha256:${'d'.repeat(64)}`,
		updateState: 'completed',
		healthyTasks: 1,
		environment: ['AUTH_E2E_TEST_SECRET', 'CONVEX_INTERNAL_URL', 'ORIGIN']
	});

	async function runDocker(stage: Stage, service: ServiceState, served?: string) {
		const origin = serve(stage);
		let now = 0;
		const result = await probe(['--stage', 'selfhost-web', '--sha', SHA], {
			env: {
				DEPLOY_DOCKER_ENDPOINT: 'host=unix:///var/run/docker.sock',
				DEPLOY_ORIGIN: origin,
				CONVEX_PROJECT_ID: '7'
			},
			fetch: (url, init) => fetch(url, init),
			readState: async (path) => {
				if (path !== 'SaasStarter/selfhost-web/output')
					throw new Error(`${path}: path does not exist`);
				return {
					siteUrl: served ?? origin,
					serviceName: 'saas-starter-selfhost-web-web',
					image: IMAGE,
					convexUrl: CONVEX_URL,
					convexSiteUrl: CONVEX_SITE_URL,
					sha: SHA
				};
			},
			runtimeBindingNames: () => ['AUTH_E2E_TEST_SECRET', 'CONVEX_INTERNAL_URL'],
			service: async (endpoint, name) => {
				expect([endpoint, name]).toEqual([
					'host=unix:///var/run/docker.sock',
					'saas-starter-selfhost-web-web'
				]);
				return service;
			},
			cloudflareApi: `${origin}/client/v4`,
			routeWait: { deadlineMs: 200_000, intervalMs: 20_000, stableMs: 60_000 },
			sleep: async (ms) => {
				now += ms;
			},
			now: () => now
		});
		return {
			checks: result.findings.map((finding) => finding.check),
			failed: result.findings.filter((finding) => finding.failure !== undefined)
		};
	}

	it('refuses a stack output that points the probe at another origin', async () => {
		await expect(
			runDocker(healthyStage(), healthyService(), 'http://169.254.169.254')
		).rejects.toThrow(/stage origin/);
	});

	it('passes a healthy release with the shared and the Docker checks', async () => {
		const { checks, failed } = await runDocker(healthyStage(), healthyService());
		expect(failed).toEqual([]);
		expect(checks).toEqual([...DOCKER_CHECKS]);
	});

	it('passes a first deploy, which has no update status', async () => {
		const { failed } = await runDocker(healthyStage(), {
			...healthyService(),
			updateState: undefined
		});
		expect(failed).toEqual([]);
	});

	it.each(['rollback_completed', 'paused', 'updating'])(
		'fails an update that ended %s',
		async (updateState) => {
			const { failed } = await runDocker(healthyStage(), { ...healthyService(), updateState });
			expect(failed).toEqual([
				{ check: 'update status', failure: `the last update is ${updateState}` }
			]);
		}
	);

	it.each<[string, Partial<ServiceState>, Check]>([
		['another image', { image: 'other:1' }, 'service image'],
		['no healthy task', { healthyTasks: 0 }, 'task health'],
		[
			'an extra variable',
			{ environment: [...healthyService().environment, 'X'] },
			'environment names'
		],
		[
			'no ORIGIN',
			{ environment: ['AUTH_E2E_TEST_SECRET', 'CONVEX_INTERNAL_URL'] },
			'environment names'
		]
	])('fails a service with %s', async (_case, change, check) => {
		const { failed } = await runDocker(healthyStage(), { ...healthyService(), ...change });
		expect(failed.map((finding) => finding.check)).toEqual([check]);
	});

	it('fails a release whose auth health answers 503', async () => {
		const stage = healthyStage();
		stage.routes['/api/auth/ok'] = () => json({ ok: false }, { status: 503 });
		const { failed } = await runDocker(stage, healthyService());
		expect(failed.map((finding) => finding.check)).toEqual(['auth health']);
	});
});
