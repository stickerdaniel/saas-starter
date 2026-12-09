// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	assertBuildMetadata,
	assertMetadata,
	discoverPreview,
	fetchJson,
	latestCloudflarePreview,
	metadataCheckMode,
	readMetadata,
	resolveBuild,
	triggeringCheckId,
	verifiedCloudflarePreview,
	waitForBuild,
	backendKey,
	cases,
	reconcile,
	shardCount,
	type PreviewCheck,
	type Report,
	type VerifiedBuild
} from './e2e-ci';
import {
	alias,
	backends,
	check,
	closeServers,
	current,
	json,
	old,
	runCli,
	serve,
	sha,
	uuid,
	type Handler
} from './e2e-ci.fixtures';
import { required } from '@repo/tooling/src/required.ts';
function report(ids: string[]): Report {
	return {
		suites: [
			{
				specs: ids.map((id) => ({
					id,
					tests: [
						{
							projectName: 'public',
							expectedStatus: 'passed',
							status: 'expected',
							results: [{ status: 'passed' }]
						}
					]
				}))
			}
		]
	};
}
describe('complete preview result aggregation', () => {
	it('requires each collected case exactly once, independently of lane count', () => {
		const inventory = report(['a', 'b', 'c']);
		expect(reconcile(inventory, [report(['a']), report(['b', 'c'])]).cases).toBe(3);
		expect(() => reconcile(inventory, [report(['a']), report(['b'])])).toThrow('Missing execution');
		expect(() => reconcile(inventory, [report(['a', 'b']), report(['b', 'c'])])).toThrow(
			'Duplicate execution'
		);
		expect(() => reconcile(inventory, [report([])])).toThrow('Empty E2E shard');
		const failed = report(['a', 'b', 'c']);
		cases(failed).values().next().value!.status = 'unexpected';
		expect(() => reconcile(inventory, [failed])).toThrow('did not pass');
	});
	it('rejects incomplete lifecycle evidence and unexecuted cases', () => {
		const failed = report(['a']);
		failed.errors = [{ message: 'cleanup failed' }];
		expect(() => reconcile(report(['a']), [failed])).toThrow('lifecycle');
		delete failed.errors;
		cases(failed).values().next().value!.results = [];
		expect(() => reconcile(report(['a']), [failed])).toThrow('did not pass');
	});
	it('fails on a moving frontend or mismatched backend', () => {
		const config = { convexUrl: 'https://a.convex.cloud', convexSiteUrl: 'https://a.convex.site' };
		const expected = { ...config, sha: 'abc' };
		expect(() => assertMetadata({ version: 'abc' }, config, expected)).not.toThrow();
		expect(() => assertMetadata({ version: 'old' }, config, expected)).toThrow('revision');
		expect(() =>
			assertMetadata(
				{ version: 'abc' },
				{ ...config, convexUrl: 'https://b.convex.cloud' },
				expected
			)
		).toThrow('discovery');
	});
	it('validates counts and keys the writer lock by canonical backend origin', () => {
		expect(shardCount(undefined)).toBe(1);
		expect(shardCount('3')).toBe(3);
		for (const bad of ['0', '-1', '1.5', '33', 'two']) expect(() => shardCount(bad)).toThrow();
		expect(backendKey('https://a.convex.cloud')).toBe(backendKey('https://a.convex.cloud/'));
		expect(backendKey('https://a.convex.cloud')).not.toBe(backendKey('https://b.convex.cloud'));
	});
});

/** Spellings that `new URL` normalizes into a valid origin but that are unsafe to export raw. */
const unsafeOrigins = (origin: string) => [
	`${origin}\nREVIEW_EXTRA=1`,
	`${origin}\r\nREVIEW_EXTRA=1`,
	`${origin}\r`,
	`${origin.slice(0, 12)}\n${origin.slice(12)}`,
	`\t${origin}`,
	` ${origin}`,
	`${origin}\u0000`
];

describe('Cloudflare build record selection', () => {
	it('binds origin and build UUID to one successful record of the exact commit', () => {
		expect(verifiedCloudflarePreview(check(), sha)).toEqual({
			checkId: 2,
			sha,
			origin: alias,
			buildUuid: current,
			versionOrigin: 'https://7f285582-starter.example.workers.dev'
		});
		expect(verifiedCloudflarePreview(check(), sha, `${alias}/`).origin).toBe(alias);
		const twoVersions = check();
		twoVersions.output.summary += 'Preview URL: https://8a396693-starter.example.workers.dev\n';
		expect(verifiedCloudflarePreview(twoVersions, sha).versionOrigin).toBeUndefined();
		for (const input of [
			'https://attacker.example.com',
			'http://branch-starter.example.workers.dev',
			'https://branch-starter.example.workers.dev@attacker.example.com',
			'https://branch-starter.example.workers.dev/?redirect=evil'
		])
			expect(() => verifiedCloudflarePreview(check(), sha, input)).toThrow();
		for (const record of [
			check({ app: { slug: 'github-actions' } }),
			check({ head_sha: 'b'.repeat(40) }),
			check({ conclusion: 'failure' }),
			check({ status: 'in_progress', conclusion: null })
		])
			expect(() => verifiedCloudflarePreview(record, sha)).toThrow('successful Cloudflare');
		for (const build of ['not-a-uuid', '', `${current}0`])
			expect(() => verifiedCloudflarePreview(check({ build }), sha)).toThrow('build UUID');
		const twice = check();
		twice.output.summary += `Build ID: [${old}](https://dash.cloudflare.com/x)\n`;
		expect(() => verifiedCloudflarePreview(twice, sha)).toThrow('build UUID');
	});

	it('selects the newest completed build for a manual origin regardless of record order', () => {
		const records = [
			check({ id: 1, build: old, completed_at: '2026-10-02T14:00:00Z' }),
			check({ id: 3, build: current, completed_at: '2026-10-02T15:00:00Z' }),
			check({
				id: 4,
				build: uuid('d'),
				conclusion: 'failure',
				completed_at: '2026-10-02T16:00:00Z'
			}),
			check({ id: 5, status: 'in_progress', conclusion: null, completed_at: null }),
			check({ id: 6, build: uuid('e'), head_sha: 'b'.repeat(40) })
		];
		for (const order of [records, [...records].reverse()])
			expect(latestCloudflarePreview(order, sha, alias)).toMatchObject({
				checkId: 3,
				buildUuid: current
			});
		const tied = [check({ id: 7, build: old }), check({ id: 8, build: current })];
		expect(latestCloudflarePreview(tied, sha, alias).buildUuid).toBe(current);
		expect(latestCloudflarePreview([...tied].reverse(), sha, alias).buildUuid).toBe(current);
	});

	it('never borrows a build identity from a record that did not publish the origin', () => {
		const otherAlias = check({ id: 9, build: current, completed_at: '2026-10-02T15:00:00Z' });
		otherAlias.output.summary = otherAlias.output.summary!.replace(
			alias,
			'https://other.example.workers.dev'
		);
		const older = check({ id: 1, build: old, completed_at: '2026-10-02T14:00:00Z' });
		expect(latestCloudflarePreview([otherAlias, older], sha, alias)).toMatchObject({
			checkId: 1,
			buildUuid: old
		});
		const newestMalformed = check({
			id: 10,
			build: 'broken',
			completed_at: '2026-10-02T16:00:00Z'
		});
		expect(() => latestCloudflarePreview([older, newestMalformed], sha, alias)).toThrow(
			'build UUID'
		);
	});

	it('rejects malformed check IDs and completion times instead of ordering them', () => {
		const withId = (id: unknown, overrides: Partial<PreviewCheck> = {}) =>
			({ ...check(overrides), id }) as unknown as PreviewCheck;
		for (const id of [undefined, '2', 'bad-A', 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
			expect(() => verifiedCloudflarePreview(withId(id), sha)).toThrow('check ID');
			expect(() => latestCloudflarePreview([withId(id)], sha, alias)).toThrow('check ID');
		}
		const ties = [withId('bad-A'), withId('bad-B')];
		for (const order of [ties, [...ties].reverse()])
			expect(() => latestCloudflarePreview(order, sha, alias)).toThrow('check ID');
		for (const completed_at of [
			null,
			'not-a-time',
			'2026-10-02',
			'2026-02-30T00:00:00Z',
			'2026-10-02T24:00:00Z'
		]) {
			expect(() => latestCloudflarePreview([check({ completed_at })], sha, alias)).toThrow(
				'completion time'
			);
			// A malformed newest candidate is not skipped in favour of an older valid one.
			const older = check({ id: 1, build: old, completed_at: '2026-10-02T14:00:00Z' });
			for (const order of [
				[older, check({ id: 9, completed_at })],
				[check({ id: 9, completed_at }), older]
			])
				expect(() => latestCloudflarePreview(order, sha, alias)).toThrow('completion time');
		}
		expect(latestCloudflarePreview([check({ id: 9 })], sha, alias).checkId).toBe(9);
		expect(
			latestCloudflarePreview(
				[check({ id: 1, completed_at: '2026-10-02T15:56:23+01:00' }), check({ id: 2 })],
				sha,
				alias
			).checkId
		).toBe(2);
	});
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
	closeServers();
});

describe('bounded metadata reads', () => {
	it('fails a response whose body stalls after the headers', async () => {
		const server = await serve((_, response) => {
			response.writeHead(200, { 'content-type': 'application/json' });
			response.write('{"convexUrl":');
		});
		const started = Date.now();
		await expect(fetchJson(server.origin, {}, 200)).rejects.toThrow('timed out after 200ms');
		expect(Date.now() - started).toBeLessThan(2_000);
	});

	it('reports HTTP failures and malformed bodies distinctly', async () => {
		const server = await serve((request, response) =>
			request.url === '/missing' ? json(response, {}, 503) : response.end('<html>')
		);
		await expect(fetchJson(`${server.origin}/missing`, {}, 1_000)).rejects.toThrow('HTTP 503');
		await expect(fetchJson(server.origin, {}, 1_000)).rejects.toThrow('malformed JSON');
	});
});

describe('automatic and manual build lookup', () => {
	const github = (api: string) => ({ api, repository: 'owner/repo', token: 'token' });

	it('retrieves the triggering check by ID instead of searching a commit page', async () => {
		const newer = check({ id: 99, build: uuid('d'), completed_at: '2026-10-02T16:00:00Z' });
		const api = await serve((request, response) =>
			request.url === '/repos/owner/repo/check-runs/2'
				? json(response, check())
				: json(response, { total_count: 1, check_runs: [newer] })
		);
		await expect(resolveBuild({ sha, checkRunId: 2, github: github(api.origin) })).resolves.toEqual(
			{
				checkId: 2,
				sha,
				origin: alias,
				buildUuid: current,
				versionOrigin: 'https://7f285582-starter.example.workers.dev'
			}
		);
		expect(api.paths).toEqual(['/repos/owner/repo/check-runs/2']);
	});

	it('rejects a record that does not match the requested check or tested commit', async () => {
		const api = await serve((request, response) =>
			json(
				response,
				request.url!.endsWith('/7') ? check({ id: 8 }) : check({ head_sha: 'b'.repeat(40) })
			)
		);
		await expect(resolveBuild({ sha, checkRunId: 7, github: github(api.origin) })).rejects.toThrow(
			'different record'
		);
		await expect(resolveBuild({ sha, checkRunId: 2, github: github(api.origin) })).rejects.toThrow(
			'successful Cloudflare'
		);
	});

	it('pages through every check run for a manual dispatch', async () => {
		const filler = Array.from({ length: 100 }, (_, index) => ({
			...check({ id: 1_000 + index }),
			app: { slug: 'github-actions' }
		}));
		const api = await serve((request, response) => {
			const page = new URL(request.url!, 'http://api').searchParams.get('page');
			json(response, {
				total_count: 102,
				check_runs:
					page === '1'
						? filler
						: [check({ id: 2, build: old, completed_at: '2026-10-02T14:00:00Z' }), check({ id: 3 })]
			});
		});
		await expect(
			resolveBuild({ sha, previewUrl: alias, github: github(api.origin) })
		).resolves.toMatchObject({ checkId: 3, buildUuid: current });
		expect(api.paths).toHaveLength(2);
		for (const path of api.paths)
			expect(new URL(path, 'http://api').searchParams.get('filter')).toBe('all');
	});

	it('fails instead of selecting from a truncated collection', async () => {
		const api = await serve((request, response) => {
			const page = Number(new URL(request.url!, 'http://api').searchParams.get('page'));
			json(response, {
				total_count: 5_000,
				check_runs: Array.from({ length: 100 }, (_, index) => check({ id: page * 1_000 + index }))
			});
		});
		await expect(
			resolveBuild({ sha, previewUrl: alias, github: github(api.origin) })
		).rejects.toThrow('lookup incomplete: read 1000 of 5000');
		const short = await serve((_, response) =>
			json(response, { total_count: 3, check_runs: [check()] })
		);
		await expect(
			resolveBuild({ sha, previewUrl: alias, github: github(short.origin) })
		).rejects.toThrow('lookup incomplete');
	});

	it('rejects malformed or inconsistent collection evidence', async () => {
		const lookup = async (body: unknown) => {
			const api = await serve((_, response) => json(response, body));
			return resolveBuild({ sha, previewUrl: alias, github: github(api.origin) });
		};
		for (const total_count of [-1, 0, 0.5, '1'])
			await expect(lookup({ total_count, check_runs: [check()] })).rejects.toThrow(
				/unexpected check-run page|inconsistent/
			);
		for (const id of ['2', undefined, 0])
			await expect(lookup({ total_count: 1, check_runs: [{ ...check(), id }] })).rejects.toThrow(
				'check ID'
			);
		await expect(
			lookup({ total_count: 1, check_runs: [check({ completed_at: null })] })
		).rejects.toThrow('completion time');
		await expect(lookup({ total_count: 1, check_runs: [check()] })).resolves.toMatchObject({
			checkId: 2,
			buildUuid: current
		});
	});

	it('takes the exact check ID from the explicit input or the legacy event payload', () => {
		const directory = mkdtempSync(join(tmpdir(), 'e2e-ci-event-'));
		try {
			const event = (body: unknown) => {
				const file = join(directory, `${Math.random()}.json`);
				writeFileSync(file, JSON.stringify(body));
				return file;
			};
			expect(triggeringCheckId({ E2E_CHECK_RUN_ID: '42' })).toBe(42);
			expect(
				triggeringCheckId({
					E2E_CHECK_RUN_ID: '',
					GITHUB_EVENT_PATH: event({ check_run: { id: 43 } })
				})
			).toBe(43);
			expect(triggeringCheckId({ GITHUB_EVENT_PATH: event({ inputs: { sha } }) })).toBeUndefined();
			expect(triggeringCheckId({})).toBeUndefined();
			for (const env of [
				{ E2E_CHECK_RUN_ID: 'abc' },
				{ E2E_CHECK_RUN_ID: '0' },
				{ GITHUB_EVENT_PATH: event({ check_run: { id: '1; rm' } }) },
				{ GITHUB_EVENT_PATH: event({ check_run: { id: null } }) }
			])
				expect(() => triggeringCheckId(env)).toThrow('numeric triggering check');
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});
});

describe('preview build discovery', () => {
	const build: VerifiedBuild = { checkId: 2, sha, origin: alias, buildUuid: current };
	const budget = { overallMs: 2_000, attemptMs: 300, retryDelayMs: 10 };
	/** Real HTTP against a local server standing in for the HTTPS alias. */
	async function servedAlias(responses: Handler[]) {
		let index = 0;
		const server = await serve((request, response) =>
			required(responses[Math.min(index++, responses.length - 1)], 'alias response')(
				request,
				response
			)
		);
		const fetcher = ((url: string | URL, init?: RequestInit) =>
			fetch(String(url).replace(alias, server.origin), init)) as typeof fetch;
		return { server, fetch: fetcher };
	}
	const serving =
		(config: Record<string, unknown>): Handler =>
		(_, response) =>
			json(response, { ...backends, generatedAt: 'now', ...config });

	it('waits through an old commit until the selected build is served', async () => {
		const target = await servedAlias([
			serving({ sourceSha: 'b'.repeat(40), buildUuid: old }),
			serving({ sourceSha: sha, buildUuid: current })
		]);
		await expect(discoverPreview(build, { fetch: target.fetch, budget })).resolves.toEqual({
			...build,
			...backends
		});
		expect(target.server.paths).toEqual([
			'/.well-known/e2e-config.json',
			'/.well-known/e2e-config.json'
		]);
	});

	it('keeps the Worker version id the selected build serves', async () => {
		const versionId = '9b1d2c3e-4f50-4a61-8b72-9c83d94ea5fb';
		const target = await servedAlias([serving({ sourceSha: sha, buildUuid: current, versionId })]);
		await expect(discoverPreview(build, { fetch: target.fetch, budget })).resolves.toEqual({
			...build,
			...backends,
			versionId
		});
	});

	it('rejects the same commit built earlier until the selected build UUID arrives', async () => {
		const target = await servedAlias([
			serving({ sourceSha: sha, buildUuid: old }),
			serving({ sourceSha: sha, buildUuid: old }),
			serving({ sourceSha: sha, buildUuid: current })
		]);
		await expect(discoverPreview(build, { fetch: target.fetch, budget })).resolves.toMatchObject({
			buildUuid: current
		});
		expect(target.server.paths).toHaveLength(3);
	});

	it('retries failed, malformed and stalled responses within the overall budget', async () => {
		const target = await servedAlias([
			(_, response) => json(response, {}, 503),
			(_, response) => response.end('not json'),
			(_, response) => {
				response.writeHead(200);
				response.write('{');
			},
			serving({ sourceSha: sha, buildUuid: current })
		]);
		await expect(discoverPreview(build, { fetch: target.fetch, budget })).resolves.toMatchObject({
			buildUuid: current
		});
	});

	it.each([1_500, 10_000])(
		'stops with the last observation when a %i ms retry cannot fit',
		async (retryDelayMs) => {
			vi.useFakeTimers();
			const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => {
				await new Promise((resolve) => setTimeout(resolve, 500));
				return Response.json({ ...backends, generatedAt: 'now', sourceSha: sha, buildUuid: old });
			});
			const failure = vi.fn();
			const discovery = discoverPreview(build, {
				fetch: fetcher,
				budget: { overallMs: 2_000, attemptMs: 2_000, retryDelayMs }
			}).catch(failure);
			await vi.advanceTimersByTimeAsync(500);
			expect(failure, 'Stop immediately when no full retry delay fits').toHaveBeenCalledWith(
				expect.objectContaining({
					message: expect.stringContaining(
						`1 attempts; last: served source "${sha}", build "${old}"`
					)
				})
			);
			await discovery;
			expect(fetcher).toHaveBeenCalledTimes(1);
		}
	);

	it('reports superseded and stalled previews when discovery cannot succeed', async () => {
		const legacy = await servedAlias([serving({})]);
		await expect(
			discoverPreview(build, { fetch: legacy.fetch, budget: { ...budget, overallMs: 200 } })
		).rejects.toThrow('superseded');
		const stalled = await servedAlias([
			(_, response) => {
				response.writeHead(200);
				response.write('{');
			}
		]);
		await expect(
			discoverPreview(build, { fetch: stalled.fetch, budget: { ...budget, overallMs: 500 } })
		).rejects.toThrow('timed out');
	});

	it('rejects invalid backend origins of the selected build without retrying', async () => {
		const target = await servedAlias([
			serving({ sourceSha: sha, buildUuid: current, convexUrl: 'https://evil.example/path' })
		]);
		await expect(discoverPreview(build, { fetch: target.fetch, budget })).rejects.toThrow(
			'backend origin'
		);
		expect(target.server.paths).toHaveLength(1);
	});

	it('rejects control and whitespace bytes the URL parser would silently drop', async () => {
		for (const field of ['convexUrl', 'convexSiteUrl'] as const)
			for (const value of unsafeOrigins(backends[field])) {
				const target = await servedAlias([
					serving({ sourceSha: sha, buildUuid: current, [field]: value })
				]);
				await expect(discoverPreview(build, { fetch: target.fetch, budget })).rejects.toThrow(
					'backend origin'
				);
			}
		for (const origins of [
			{ convexUrl: `${backends.convexUrl}/`, convexSiteUrl: `${backends.convexSiteUrl}/` },
			{ convexUrl: 'https://münchen.example', convexSiteUrl: 'https://münchen.example:8443/' }
		]) {
			const target = await servedAlias([
				serving({ sourceSha: sha, buildUuid: current, ...origins })
			]);
			// Preserve valid origin spellings, including IDNs and trailing slashes.
			await expect(discoverPreview(build, { fetch: target.fetch, budget })).resolves.toMatchObject(
				origins
			);
			expect(() =>
				assertBuildMetadata(
					{ version: sha },
					{ ...origins, sourceSha: sha, buildUuid: current },
					{ sha, buildUuid: current, ...origins }
				)
			).not.toThrow();
		}
	});

	it('bypasses caches and forwards the preview access headers', async () => {
		const headers: Array<IncomingMessage['headers']> = [];
		const target = await servedAlias([
			(request, response) => {
				headers.push(request.headers);
				serving({ sourceSha: sha, buildUuid: current })(request, response);
			}
		]);
		await discoverPreview(build, {
			fetch: target.fetch,
			budget,
			headers: { 'CF-Access-Client-Id': 'client' }
		});
		expect(headers).toMatchObject([
			{ 'cache-control': 'no-cache', 'cf-access-client-id': 'client' }
		]);
	});
});

describe('preview metadata policies', () => {
	const version = { version: sha };
	const expected = { sha, buildUuid: current, ...backends };

	it('strictly requires the accepted Workers build', () => {
		expect(() =>
			assertBuildMetadata(version, { ...backends, sourceSha: sha, buildUuid: current }, expected)
		).not.toThrow();
		expect(() =>
			assertBuildMetadata(version, { ...backends, sourceSha: sha, buildUuid: old }, expected)
		).toThrow('Preview build changed');
		expect(() => assertBuildMetadata(version, backends, expected)).toThrow('Preview build changed');
		for (const buildUuid of ['', 'undefined'])
			expect(() =>
				assertBuildMetadata(
					version,
					{ ...backends, sourceSha: sha, buildUuid: current },
					{
						...expected,
						buildUuid
					}
				)
			).toThrow('requires the accepted source SHA and build UUID');
		expect(() =>
			assertBuildMetadata(
				version,
				{ ...backends, sourceSha: sha, buildUuid: current, convexUrl: 'https://b.convex.cloud' },
				expected
			)
		).toThrow('discovery');
	});

	it('requires the accepted Worker version when one was accepted', () => {
		const versionId = '9b1d2c3e-4f50-4a61-8b72-9c83d94ea5fb';
		const served = { ...backends, sourceSha: sha, buildUuid: current };
		expect(() =>
			assertBuildMetadata(version, { ...served, versionId }, { ...expected, versionId })
		).not.toThrow();
		expect(() =>
			assertBuildMetadata(
				version,
				{ ...served, versionId: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d' },
				{ ...expected, versionId }
			)
		).toThrow('Preview version changed');
		expect(() => assertBuildMetadata(version, served, { ...expected, versionId })).toThrow(
			'Preview version changed'
		);
	});

	it('keeps the generic check for configs without a build identity', () => {
		expect(() => assertMetadata(version, backends, expected)).not.toThrow();
	});

	it('rejects an older Worker serving the same commit and backend', () => {
		const versionId = uuid('a');
		const config = { ...backends, versionId };
		expect(() => assertMetadata(version, config, { ...expected, versionId })).not.toThrow();
		expect(() =>
			assertMetadata(version, { ...config, versionId: uuid('b') }, { ...expected, versionId })
		).toThrow('Preview version changed');
	});

	describe('waiting for the accepted build', () => {
		const previous = 'f'.repeat(40);
		const builds = {
			previous: {
				version: { version: previous },
				config: {
					convexUrl: 'https://previous-heron.convex.cloud',
					convexSiteUrl: 'https://previous-heron.convex.site',
					sourceSha: previous,
					buildUuid: old,
					generatedAt: 'earlier'
				}
			},
			rebuilt: {
				version,
				config: { ...backends, sourceSha: sha, buildUuid: uuid('d'), generatedAt: 'before' }
			},
			accepted: {
				version,
				config: { ...backends, sourceSha: sha, buildUuid: current, generatedAt: 'now' }
			}
		};
		type Build = keyof typeof builds;
		/** Each sample reads the version file and the discovery file in separate requests. */
		function alias(samples: Array<[Build, Build]>) {
			const reads = vi.fn(async () => {
				const [front, discovery] = required(
					samples[Math.min(reads.mock.calls.length - 1, samples.length - 1)],
					'served sample'
				);
				return [builds[front].version, builds[discovery].config] as const;
			});
			return reads;
		}
		async function settle(check: Promise<unknown>, ms = 20_000) {
			let outcome = 'pending';
			void check.then(
				() => (outcome = 'passed'),
				(error: Error) => (outcome = error.message)
			);
			await vi.advanceTimersByTimeAsync(ms);
			return outcome;
		}
		function preview(answers: Array<'stall' | 'ok' | number>) {
			const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => {
				const answer = answers[fetcher.mock.calls.length - 1] ?? 'ok';
				if (answer === 'stall') return new Promise<Response>(() => {});
				if (answer !== 'ok') return new Response('unavailable', { status: answer });
				const { pathname } = new URL(String(url));
				return Response.json(pathname === '/_app/version.json' ? version : builds.accepted.config);
			});
			const sample = () =>
				readMetadata((path) =>
					fetchJson(new URL(path, 'https://branch.example.workers.dev'), {}, 20_000, fetcher)
				);
			return { fetcher, sample };
		}

		it('reads a file again after one read that times out or fails', async () => {
			vi.useFakeTimers();
			vi.spyOn(console, 'log').mockImplementation(() => {});
			for (const [answers, waitMs] of [
				[['stall'], 10_000],
				[['stall'], 0],
				[[503], 10_000],
				[['ok', 502], 0]
			] as const) {
				const { fetcher, sample } = preview([...answers]);
				expect(
					await settle(waitForBuild(sample, expected, { waitMs: waitMs, stableMs: 0 }), 30_000)
				).toBe('passed');
				expect(fetcher).toHaveBeenCalledTimes(3);
			}
		});

		it('fails a preview that stays down after three reads of one file', async () => {
			vi.useFakeTimers();
			vi.spyOn(console, 'log').mockImplementation(() => {});
			const down = preview(['stall', 'stall', 'stall', 'stall']);
			const check = waitForBuild(down.sample, expected, { waitMs: 10_000, stableMs: 0 });
			expect(await settle(check, 61_999)).toBe('pending');
			expect(await settle(check, 1)).toBe('timed out after 20000ms');
			expect(down.fetcher).toHaveBeenCalledTimes(3);
			const failing = preview([503, 503, 503, 503]);
			expect(
				await settle(waitForBuild(failing.sample, expected, { waitMs: 0, stableMs: 0 }), 2_000)
			).toMatch(/^HTTP 503 /);
			expect(failing.fetcher).toHaveBeenCalledTimes(3);
		});

		it('samples again while the alias mixes the previous and the accepted build', async () => {
			vi.useFakeTimers();
			vi.spyOn(console, 'log').mockImplementation(() => {});
			const sample = alias([
				['previous', 'previous'],
				['accepted', 'previous'],
				['accepted', 'accepted']
			]);
			expect(await settle(waitForBuild(sample, expected, { waitMs: 10_000, stableMs: 0 }))).toBe(
				'passed'
			);
			expect(sample).toHaveBeenCalledTimes(3);
		});

		it('passes only after the accepted build answered every sample of the stable window', async () => {
			vi.useFakeTimers();
			vi.spyOn(console, 'log').mockImplementation(() => {});
			const sample = alias([
				['accepted', 'accepted'],
				['accepted', 'accepted'],
				['accepted', 'accepted'],
				['previous', 'previous'],
				['accepted', 'accepted']
			]);
			const check = waitForBuild(sample, expected, { waitMs: 10_000, stableMs: 2_000 });
			expect(await settle(check, 3_999)).toBe('pending');
			expect(await settle(check, 1)).toBe('passed');
			expect(sample).toHaveBeenCalledTimes(9);
		});

		it('fails when the alias still mixes builds at the deadline', async () => {
			vi.useFakeTimers();
			vi.spyOn(console, 'log').mockImplementation(() => {});
			const sample = alias(
				Array.from({ length: 40 }, (_, index): [Build, Build] =>
					index % 3 === 2 ? ['accepted', 'previous'] : ['accepted', 'accepted']
				)
			);
			const message = await settle(
				waitForBuild(sample, expected, { waitMs: 5_000, stableMs: 2_000 })
			);
			expect(message).toContain(`served build "${old}" of "${previous}", expected ${current}`);
		});

		it('fails at once when the accepted build names other backends', async () => {
			vi.useFakeTimers();
			const sample = vi.fn(
				async () =>
					[
						version,
						{ ...builds.accepted.config, convexUrl: builds.previous.config.convexUrl }
					] as const
			);
			expect(await settle(waitForBuild(sample, expected, { waitMs: 10_000, stableMs: 0 }))).toBe(
				'Preview backend discovery changed'
			);
			expect(sample).toHaveBeenCalledTimes(1);
		});

		it('names the last mixed sample when the wait ends', async () => {
			vi.useFakeTimers();
			vi.spyOn(console, 'log').mockImplementation(() => {});
			const sample = alias([
				...Array.from({ length: 19 }, (): [Build, Build] => ['accepted', 'rebuilt']),
				['accepted', 'previous']
			]);
			const message = await settle(waitForBuild(sample, expected, { waitMs: 10_000, stableMs: 0 }));
			expect(message).toContain(`served build "${old}" of "${previous}", expected ${current}`);
			expect(message).not.toContain(uuid('d'));
			expect(sample).toHaveBeenCalledTimes(20);
			const after = alias([['accepted', 'previous']]);
			expect(await settle(waitForBuild(after, expected, { waitMs: 0, stableMs: 0 }))).toContain(
				'Preview build changed'
			);
			expect(after).toHaveBeenCalledTimes(1);
		});

		it('starts no sample once the wait ended behind a late timer', async () => {
			vi.useFakeTimers();
			vi.spyOn(console, 'log').mockImplementation(() => {});
			const onTime = globalThis.setTimeout;
			vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms = 0) =>
				onTime(run, ms + 101)) as typeof setTimeout);
			const sample = alias([
				['accepted', 'rebuilt'],
				['accepted', 'accepted']
			]);
			const message = await settle(waitForBuild(sample, expected, { waitMs: 600, stableMs: 0 }));
			expect(message).toContain('Preview build changed');
			expect(message).toContain(uuid('d'));
			expect(sample).toHaveBeenCalledTimes(1);
		});
	});

	it('maps only known action policies', () => {
		expect(metadataCheckMode(undefined)).toBe('check');
		expect(metadataCheckMode('')).toBe('check');
		expect(metadataCheckMode('generic')).toBe('check');
		expect(metadataCheckMode('cf-build')).toBe('check-cf-build');
		for (const policy of ['strict', 'CF-BUILD', 'check-cf-build'])
			expect(() => metadataCheckMode(policy)).toThrow('Unknown metadata policy');
	});
});

describe('workflow compatibility', () => {
	it('keeps the legacy resolve-target invocation working from the event payload', async () => {
		const api = await serve((request, response) =>
			request.url === '/repos/owner/repo/check-runs/2'
				? json(response, check())
				: json(response, { message: 'Not Found' }, 404)
		);
		const directory = mkdtempSync(join(tmpdir(), 'e2e-ci-legacy-'));
		try {
			const githubEnv = join(directory, 'env');
			const eventPath = join(directory, 'event.json');
			writeFileSync(githubEnv, '');
			writeFileSync(eventPath, JSON.stringify({ check_run: { id: 2, head_sha: sha } }));
			// Exactly the step environment of the pre-discovery workflow definition.
			const result = await runCli(['resolve-target'], {
				GH_TOKEN: 'token',
				E2E_EXPECTED_SHA: sha,
				PREVIEW_URL: '',
				SUMMARY: check().output.summary ?? '',
				GITHUB_EVENT_PATH: eventPath,
				GITHUB_API_URL: api.origin,
				GITHUB_REPOSITORY: 'owner/repo',
				GITHUB_ENV: githubEnv
			});
			expect(result.code, result.output).toBe(0);
			expect(readFileSync(githubEnv, 'utf8')).toBe(`PREVIEW_URL=${alias}\n`);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	}, 30_000);

	it('exports nothing when discovery rejects the provider record', async () => {
		const api = await serve((_, response) => json(response, check({ build: 'malformed' })));
		const directory = mkdtempSync(join(tmpdir(), 'e2e-ci-discover-'));
		try {
			const githubEnv = join(directory, 'env');
			writeFileSync(githubEnv, '');
			const result = await runCli(['discover'], {
				GH_TOKEN: 'token',
				E2E_EXPECTED_SHA: sha,
				E2E_CHECK_RUN_ID: '2',
				PREVIEW_URL: '',
				GITHUB_API_URL: api.origin,
				GITHUB_REPOSITORY: 'owner/repo',
				GITHUB_ENV: githubEnv
			});
			expect(result.code).not.toBe(0);
			expect(result.output).toContain('build UUID');
			expect(readFileSync(githubEnv, 'utf8')).toBe('');
			expect(api.paths).toEqual(['/repos/owner/repo/check-runs/2']);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	}, 30_000);

	it('exports exactly the validated backend origins and nothing for unsafe ones', async () => {
		let served: Record<string, unknown> = {};
		const site = await serve((_, response) => json(response, served));
		const api = await serve((_, response) => json(response, check()));
		const directory = mkdtempSync(join(tmpdir(), 'e2e-ci-export-'));
		try {
			// Routes only the HTTPS alias to the local site; the CLI itself is unmodified.
			const preload = join(directory, 'alias.mjs');
			writeFileSync(
				preload,
				`const original = globalThis.fetch;\nglobalThis.fetch = (input, init) => original(String(input).replace(${JSON.stringify(alias)}, ${JSON.stringify(site.origin)}), init);\n`
			);
			const githubEnv = join(directory, 'env');
			const discover = () => {
				writeFileSync(githubEnv, '');
				return runCli(
					['discover'],
					{
						GH_TOKEN: 'token',
						E2E_EXPECTED_SHA: sha,
						E2E_CHECK_RUN_ID: '2',
						PREVIEW_URL: '',
						GITHUB_API_URL: api.origin,
						GITHUB_REPOSITORY: 'owner/repo',
						GITHUB_ENV: githubEnv
					},
					[`--preload=${preload.replaceAll('\\', '/')}`]
				);
			};
			const unsafeConfigs = (['convexUrl', 'convexSiteUrl'] as const).flatMap((field) =>
				unsafeOrigins(backends[field]).map((value) => ({ ...backends, [field]: value }))
			);
			for (const origins of unsafeConfigs) {
				served = { ...origins, sourceSha: sha, buildUuid: current };
				const result = await discover();
				expect(result.code, JSON.stringify(origins)).not.toBe(0);
				expect(result.output).toContain('backend origin');
				expect(readFileSync(githubEnv, 'utf8')).toBe('');
			}
			served = { ...backends, sourceSha: sha, buildUuid: current };
			const result = await discover();
			expect(result.code, result.output).toBe(0);
			expect(readFileSync(githubEnv, 'utf8')).toBe(
				`PUBLIC_SITE_URL=${alias}\nPUBLIC_CONVEX_URL=${backends.convexUrl}\nPUBLIC_CONVEX_SITE_URL=${backends.convexSiteUrl}\nE2E_BUILD_UUID=${current}\n`
			);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	}, 60_000);

	it('verifies the preview identity after one failed read of a metadata file', async () => {
		let failing = '';
		const site = await serve((request, response) => {
			if (request.url === failing) {
				failing = '';
				return json(response, { message: 'unavailable' }, 503);
			}
			json(
				response,
				request.url === '/_app/version.json'
					? { version: sha }
					: { ...backends, sourceSha: sha, buildUuid: current, generatedAt: 'now' }
			);
		});
		const version = '/_app/version.json';
		const discovery = '/.well-known/e2e-config.json';
		for (const [policy, args, file, reads] of [
			['cf-build', [], version, [version, version, discovery]],
			['generic', [], discovery, [version, discovery, discovery]]
		] as const) {
			failing = file;
			const result = await runCli(['check-policy', ...args], {
				E2E_METADATA_POLICY: policy,
				E2E_EXPECTED_SHA: sha,
				E2E_BUILD_UUID: current,
				PUBLIC_SITE_URL: site.origin,
				PUBLIC_CONVEX_URL: backends.convexUrl,
				PUBLIC_CONVEX_SITE_URL: backends.convexSiteUrl
			});
			expect(result.code, result.output).toBe(0);
			expect(site.paths.splice(0)).toEqual(reads);
		}
	}, 30_000);

	it('keeps sampling a matching alias before execution', async ({ signal }) => {
		const site = await serve((request, response) =>
			json(
				response,
				request.url === '/_app/version.json'
					? { version: sha }
					: { ...backends, sourceSha: sha, buildUuid: current, generatedAt: 'now' }
			)
		);
		const stop = new AbortController();
		const env = {
			E2E_METADATA_POLICY: 'cf-build',
			E2E_EXPECTED_SHA: sha,
			E2E_BUILD_UUID: current,
			PUBLIC_SITE_URL: site.origin,
			PUBLIC_CONVEX_URL: backends.convexUrl,
			PUBLIC_CONVEX_SITE_URL: backends.convexSiteUrl
		};
		let exited = false;
		const run = runCli(
			['check-policy', '--wait-for-revision'],
			env,
			[],
			AbortSignal.any([stop.signal, signal])
		).then((result) => ((exited = true), result));
		while (!exited && site.paths.length < 8)
			await new Promise((resolve) => setTimeout(resolve, 100));
		const state = exited ? (await run).output : 'sampling';
		stop.abort();
		await run;
		expect(state).toBe('sampling');
	}, 30_000);
});
