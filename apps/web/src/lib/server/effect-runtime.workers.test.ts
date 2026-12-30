// @vitest-environment node
import path from 'node:path';
import { build } from 'esbuild';
import * as Schema from 'effect/Schema';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const encode = (value: Record<string, unknown>) =>
	Buffer.from(JSON.stringify(value)).toString('base64url');
const TOKEN = `${encode({ alg: 'RS256' })}.${encode({ sub: 'user_1', exp: 4_102_444_800 })}.signature`;

const decodeMinted = Schema.decodeUnknownSync(
	Schema.Struct({ token: Schema.NullOr(Schema.String), written: Schema.Array(Schema.String) })
);

const DEADLINE_MS = 5_000;

const createExchange = () => ({
	reachedUpstream: Promise.withResolvers<void>(),
	upstreamAnswer: Promise.withResolvers<void>(),
	deadlineStarted: Promise.withResolvers<number>(),
	deadline: Promise.withResolvers<void>()
});
const exchanges = new Map<string, ReturnType<typeof createExchange>>();

function exchange(id: string) {
	const known = exchanges.get(id) ?? createExchange();
	exchanges.set(id, known);
	return known;
}

async function clock(request: Request): Promise<Response> {
	const { searchParams } = new URL(request.url);
	const { deadlineStarted, deadline } = exchange(searchParams.get('id') ?? '');
	deadlineStarted.resolve(Number(searchParams.get('ms')));
	await deadline.promise;
	return new Response();
}

async function upstream(request: Request): Promise<Response> {
	const { searchParams } = new URL(request.url);
	const mode = searchParams.get('mode');
	const { reachedUpstream, upstreamAnswer } = exchange(searchParams.get('id') ?? '');
	reachedUpstream.resolve();
	if (mode === 'stall-headers') return new Promise<Response>(() => {});
	if (mode === 'stall-body') {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode('{"token":'));
			}
		});
		return new Response(body, { headers: { 'content-type': 'application/json' } });
	}
	if (mode === 'slow') await upstreamAnswer.promise;
	return Response.json({ token: TOKEN });
}

let worker: Miniflare;

async function mint(mode: string, id: string, init: { signal?: AbortSignal } = {}) {
	const response = await worker.dispatchFetch(`http://app.test/en/app?mode=${mode}&id=${id}`, init);
	const body = await response.text();
	expect({ status: response.status, body: response.status === 200 ? '' : body }).toEqual({
		status: 200,
		body: ''
	});
	return decodeMinted(JSON.parse(body));
}

beforeAll(async () => {
	const bundle = await build({
		entryPoints: [path.join(import.meta.dirname, 'test-fixtures/mint-worker.ts')],
		bundle: true,
		format: 'esm',
		platform: 'browser',
		conditions: ['workerd', 'worker'],
		target: 'es2022',
		write: false,
		external: ['node:*']
	});
	const [script] = bundle.outputFiles;
	if (!script) throw new Error('esbuild produced no Worker script');
	worker = new Miniflare(
		convertV4MiniflareOptions({
			modules: true,
			script: script.text,
			compatibilityDate: '2026-03-31',
			compatibilityFlags: ['nodejs_compat'],
			serviceBindings: { UPSTREAM: upstream, CLOCK: clock }
		})
	);
	await worker.ready;
}, 60_000);

afterAll(async () => {
	await worker?.dispose();
});

describe('the token mint on Workers', () => {
	it('answers 20 concurrent mints, each stalled one at its own deadline', async () => {
		const stalled = Array.from({ length: 10 }, (_, index) => `stalled-${index}`);
		const healthy = Array.from({ length: 10 }, (_, index) => `healthy-${index}`);
		const ended: string[] = [];
		const stalledAnswers = new Map(
			stalled.map((id, index) => [
				id,
				mint(index % 2 === 0 ? 'stall-headers' : 'stall-body', id).finally(() => ended.push(id))
			])
		);
		await Promise.all(stalled.map((id) => exchange(id).reachedUpstream.promise));

		const healthyAnswers = await Promise.all(healthy.map((id) => mint('healthy', id)));

		expect(healthyAnswers).toEqual(
			healthy.map(() => ({ token: TOKEN, written: ['better-auth.convex_jwt'] }))
		);
		expect(ended).toEqual([]);
		await expect(
			Promise.all(stalled.map((id) => exchange(id).deadlineStarted.promise))
		).resolves.toEqual(stalled.map(() => DEADLINE_MS));

		const lastToFirst = stalled.toReversed();
		for (const [index, id] of lastToFirst.entries()) {
			exchange(id).deadline.resolve();
			await expect(stalledAnswers.get(id)).resolves.toEqual({ token: null, written: [] });
			expect(ended).toEqual(lastToFirst.slice(0, index + 1));
		}
	}, 30_000);

	it('keeps answering after a client cancels a mint', async () => {
		const client = new AbortController();
		const cancelled = expect(
			mint('slow', 'cancelled', { signal: client.signal })
		).rejects.toThrow();
		await exchange('cancelled').reachedUpstream.promise;
		client.abort();
		await cancelled;

		await expect(mint('healthy', 'before-late-answer')).resolves.toMatchObject({ token: TOKEN });

		exchange('cancelled').upstreamAnswer.resolve();
		await expect(mint('healthy', 'after-late-answer')).resolves.toMatchObject({ token: TOKEN });
	}, 30_000);
});
