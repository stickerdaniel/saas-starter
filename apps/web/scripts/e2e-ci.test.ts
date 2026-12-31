// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	assertMetadata,
	fetchJson,
	readMetadata,
	waitForVersion,
	backendKey,
	cases,
	reconcile,
	shardCount,
	type Report
} from './e2e-ci';
import { backends, closeServers, json, runCli, serve, sha, uuid } from './e2e-ci.fixtures';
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

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
	closeServers();
});

describe('preview metadata', () => {
	const version = { version: sha };
	const versionId = uuid('c');
	const expected = { sha, versionId, ...backends };

	it('requires the deployed Worker version when the stack names one', () => {
		const config = { ...backends, versionId };
		expect(() => assertMetadata(version, config, expected)).not.toThrow();
		expect(() => assertMetadata(version, { ...config, versionId: uuid('b') }, expected)).toThrow(
			'Preview version changed'
		);
		expect(() => assertMetadata(version, backends, expected)).toThrow('Preview version changed');
		expect(() =>
			assertMetadata(version, { ...config, convexUrl: 'https://b.convex.cloud' }, expected)
		).toThrow('discovery');
	});

	describe('waiting for the deployed version', () => {
		const previous = 'f'.repeat(40);
		const versions = {
			previous: {
				version: { version: previous },
				config: {
					convexUrl: 'https://previous-heron.convex.cloud',
					convexSiteUrl: 'https://previous-heron.convex.site',
					versionId: uuid('b')
				}
			},
			redeployed: { version, config: { ...backends, versionId: uuid('d') } },
			deployed: { version, config: { ...backends, versionId } }
		};
		type Served = keyof typeof versions;
		/** Each sample reads the version file and the discovery file in separate requests. */
		function stage(samples: Array<[Served, Served]>) {
			const reads = vi.fn(async () => {
				const [front, discovery] = required(
					samples[Math.min(reads.mock.calls.length - 1, samples.length - 1)],
					'served sample'
				);
				return [versions[front].version, versions[discovery].config] as const;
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
				return Response.json(
					pathname === '/_app/version.json' ? version : versions.deployed.config
				);
			});
			const sample = () =>
				readMetadata((path) =>
					fetchJson(new URL(path, 'https://stage.example.workers.dev'), {}, 20_000, fetcher)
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
					await settle(waitForVersion(sample, expected, { waitMs: waitMs, stableMs: 0 }), 30_000)
				).toBe('passed');
				expect(fetcher).toHaveBeenCalledTimes(3);
			}
		});

		it('fails a preview that stays down after three reads of one file', async () => {
			vi.useFakeTimers();
			vi.spyOn(console, 'log').mockImplementation(() => {});
			const down = preview(['stall', 'stall', 'stall', 'stall']);
			const check = waitForVersion(down.sample, expected, { waitMs: 10_000, stableMs: 0 });
			expect(await settle(check, 61_999)).toBe('pending');
			expect(await settle(check, 1)).toBe('timed out after 20000ms');
			expect(down.fetcher).toHaveBeenCalledTimes(3);
			const failing = preview([503, 503, 503, 503]);
			expect(
				await settle(waitForVersion(failing.sample, expected, { waitMs: 0, stableMs: 0 }), 2_000)
			).toMatch(/^HTTP 503 /);
			expect(failing.fetcher).toHaveBeenCalledTimes(3);
		});

		it('samples again while the stage mixes the previous and the deployed version', async () => {
			vi.useFakeTimers();
			vi.spyOn(console, 'log').mockImplementation(() => {});
			const sample = stage([
				['previous', 'previous'],
				['deployed', 'previous'],
				['deployed', 'deployed']
			]);
			expect(await settle(waitForVersion(sample, expected, { waitMs: 10_000, stableMs: 0 }))).toBe(
				'passed'
			);
			expect(sample).toHaveBeenCalledTimes(3);
		});

		it('passes only after the deployed version answered every sample of the stable window', async () => {
			vi.useFakeTimers();
			vi.spyOn(console, 'log').mockImplementation(() => {});
			const sample = stage([
				['deployed', 'deployed'],
				['deployed', 'deployed'],
				['deployed', 'deployed'],
				['previous', 'previous'],
				['deployed', 'deployed']
			]);
			const check = waitForVersion(sample, expected, { waitMs: 10_000, stableMs: 2_000 });
			expect(await settle(check, 3_999)).toBe('pending');
			expect(await settle(check, 1)).toBe('passed');
			expect(sample).toHaveBeenCalledTimes(9);
		});

		it('fails when the stage still mixes versions at the deadline', async () => {
			vi.useFakeTimers();
			vi.spyOn(console, 'log').mockImplementation(() => {});
			const sample = stage(
				Array.from({ length: 40 }, (_, index): [Served, Served] =>
					index % 3 === 2 ? ['deployed', 'redeployed'] : ['deployed', 'deployed']
				)
			);
			const message = await settle(
				waitForVersion(sample, expected, { waitMs: 5_000, stableMs: 2_000 })
			);
			expect(message).toContain(`served "${uuid('d')}", expected ${versionId}`);
		});

		it('fails at once when the deployed version names other backends', async () => {
			vi.useFakeTimers();
			const sample = vi.fn(
				async () =>
					[
						version,
						{ ...versions.deployed.config, convexUrl: versions.previous.config.convexUrl }
					] as const
			);
			expect(await settle(waitForVersion(sample, expected, { waitMs: 10_000, stableMs: 0 }))).toBe(
				'Preview backend discovery changed'
			);
			expect(sample).toHaveBeenCalledTimes(1);
		});

		it('starts no sample once the wait ended behind a late timer', async () => {
			vi.useFakeTimers();
			vi.spyOn(console, 'log').mockImplementation(() => {});
			const onTime = globalThis.setTimeout;
			vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms = 0) =>
				onTime(run, ms + 101)) as typeof setTimeout);
			const sample = stage([
				['deployed', 'redeployed'],
				['deployed', 'deployed']
			]);
			const message = await settle(waitForVersion(sample, expected, { waitMs: 600, stableMs: 0 }));
			expect(message).toContain('Preview version changed');
			expect(sample).toHaveBeenCalledTimes(1);
		});
	});
});

describe('identity check command', () => {
	const versionId = uuid('c');
	const env = (origin: string) => ({
		E2E_EXPECTED_SHA: sha,
		E2E_VERSION_ID: versionId,
		PUBLIC_SITE_URL: origin,
		PUBLIC_CONVEX_URL: backends.convexUrl,
		PUBLIC_CONVEX_SITE_URL: backends.convexSiteUrl
	});

	it('verifies the preview identity after one failed read of a metadata file', async () => {
		let failing = '';
		const site = await serve((request, response) => {
			if (request.url === failing) {
				failing = '';
				return json(response, { message: 'unavailable' }, 503);
			}
			json(
				response,
				request.url === '/_app/version.json' ? { version: sha } : { ...backends, versionId }
			);
		});
		const version = '/_app/version.json';
		const discovery = '/.well-known/e2e-config.json';
		for (const [file, reads] of [
			[version, [version, version, discovery]],
			[discovery, [version, discovery, discovery]]
		] as const) {
			failing = file;
			const result = await runCli(['check'], env(site.origin));
			expect(result.code, result.output).toBe(0);
			expect(site.paths.splice(0)).toEqual(reads);
		}
	}, 30_000);

	it('keeps sampling a matching stage before execution', async ({ signal }) => {
		const site = await serve((request, response) =>
			json(
				response,
				request.url === '/_app/version.json' ? { version: sha } : { ...backends, versionId }
			)
		);
		const stop = new AbortController();
		let exited = false;
		const run = runCli(
			['check', '--wait-for-revision'],
			env(site.origin),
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

	it('starts at the first matching sample on a host without Worker versions', async () => {
		const site = await serve((request, response) =>
			json(response, request.url === '/_app/version.json' ? { version: sha } : backends)
		);
		const result = await runCli(['check', '--wait-for-revision'], {
			...env(site.origin),
			E2E_VERSION_ID: ''
		});
		expect(result.code, result.output).toBe(0);
		expect(site.paths).toHaveLength(2);
	}, 30_000);

	it('fails an older Worker version of the same commit after execution', async () => {
		const site = await serve((request, response) =>
			json(
				response,
				request.url === '/_app/version.json'
					? { version: sha }
					: { ...backends, versionId: uuid('b') }
			)
		);
		const result = await runCli(['check'], env(site.origin));
		expect(result.code).not.toBe(0);
		expect(result.output).toContain('Preview version changed');
	}, 30_000);
});
