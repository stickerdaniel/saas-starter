import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { PUBLISHED_ACTION_NAMES, autumnSdkConstruction } = vi.hoisted(() => ({
	PUBLISHED_ACTION_NAMES: ['createCustomer'] as const,
	autumnSdkConstruction: vi.fn()
}));

vi.mock('../authServer', () => ({
	authComponent: {
		getAuthUser: vi.fn().mockResolvedValue({
			_id: 'user_1',
			name: 'Test User',
			email: 'user@example.com'
		})
	}
}));

vi.mock('../../convex/_generated/api', () => ({
	components: { autumn: {} },
	internal: {}
}));

vi.mock('@useautumn/convex', () => ({
	Autumn: class {
		options: { identify: (ctx: unknown) => unknown; secretKey: string; url?: string };

		constructor(
			_publicComponent: unknown,
			options: { identify: (ctx: unknown) => unknown; secretKey: string; url?: string }
		) {
			this.options = options;
		}

		async getAuthParams(_args?: unknown) {
			autumnSdkConstruction(this.options.secretKey);
			return { autumn: {}, identifierOpts: {} };
		}

		api() {
			return Object.fromEntries(
				PUBLISHED_ACTION_NAMES.map((name) => [
					name,
					{
						_handler: async (ctx: unknown) => {
							await this.getAuthParams({ ctx });
							return null;
						}
					}
				])
			);
		}
	}
}));

import * as autumnModule from '../autumn';
import { checkAndCountUsage, checkUsage, refundUsage, type UsageCheckOutcome } from '../autumn';

const SECRET = 'configured-autumn-key';
const TIMEOUT_MS = 8000;
const SENTINEL = 'PROVIDER-SENTINEL-41c9';

type FetchStub = (url: string, init: RequestInit) => Promise<Response>;

function stubFetch(stub: FetchStub) {
	const fetchMock = vi.fn(stub);
	vi.stubGlobal('fetch', fetchMock);
	return fetchMock;
}

const checkBody = (allowed: unknown) => Response.json({ allowed });
const providerError = (status: number) =>
	Response.json({ message: SENTINEL, code: 'provider_error' }, { status });

function untilAborted(signal: AbortSignal | null | undefined): Promise<never> {
	return new Promise((_, reject) => {
		signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
	});
}

function stallingBody(signal: AbortSignal | null | undefined): Response {
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(new TextEncoder().encode(`{"allowed":true,"note":"${SENTINEL}`));
			signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true });
		}
	});
	return new Response(body, { status: 200 });
}

function captureLogs() {
	const lines: string[] = [];
	for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
		vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
			lines.push(args.map((arg) => inspect(arg, { depth: 8 })).join(' '));
		});
	}
	return lines;
}

const count = () => checkAndCountUsage({ customerId: 'user_1', featureId: 'messages' });

function registeredAction(value: unknown) {
	return value as { _handler: (ctx: unknown, args: unknown) => Promise<unknown> };
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubEnv('AUTUMN_SECRET_KEY', SECRET);
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('published Autumn actions', () => {
	it('keeps the library-created action guarded', async () => {
		vi.stubEnv('AUTUMN_SECRET_KEY', 'am_sk_local_e2e_dummy');

		await expect(registeredAction(autumnModule.createCustomer)._handler({}, {})).rejects.toThrow(
			'[capability] billing is misconfigured'
		);

		expect(autumnSdkConstruction).not.toHaveBeenCalled();
	});

	it('constructs autumn-js only after a ready action reaches getAuthParams', async () => {
		await registeredAction(autumnModule.createCustomer)._handler({}, {});

		expect(autumnSdkConstruction).toHaveBeenCalledTimes(1);
		expect(autumnSdkConstruction).toHaveBeenCalledWith(SECRET);
	});
});

describe('checkAndCountUsage', () => {
	beforeEach(() => {
		captureLogs();
	});

	it('sends the atomic check the SDK sent, with a signal', async () => {
		const fetchMock = stubFetch(async () => checkBody(true));

		expect(await checkAndCountUsage({ customerId: 'user_1', featureId: 'messages' })).toBe(
			'counted'
		);

		const [url, init] = fetchMock.mock.calls[0]!;
		expect(url).toBe('https://api.useautumn.com/v1/check');
		expect(init).toMatchObject({
			method: 'POST',
			headers: {
				Authorization: `Bearer ${SECRET}`,
				'Content-Type': 'application/json',
				'x-api-version': '1.2'
			},
			body: JSON.stringify({
				customer_id: 'user_1',
				feature_id: 'messages',
				required_balance: 1,
				send_event: true
			})
		});
		expect(init.signal).toBeInstanceOf(AbortSignal);
	});

	it('passes a custom value as the deducted amount', async () => {
		const fetchMock = stubFetch(async () => checkBody(true));

		await checkAndCountUsage({ customerId: 'user_1', featureId: 'messages', value: 3 });

		expect(JSON.parse(String(fetchMock.mock.calls[0]![1].body))).toMatchObject({
			required_balance: 3
		});
	});

	it.each<[string, () => Response, UsageCheckOutcome]>([
		['an allowed check', () => checkBody(true), 'counted'],
		['a definitive denial', () => checkBody(false), 'denied'],
		['allowed as a string', () => checkBody('yes'), 'rejected'],
		['a success without allowed', () => Response.json({ customer_id: 'user_1' }), 'rejected'],
		['an undecodable body', () => new Response(`{"allowed": tr${SENTINEL}`), 'rejected'],
		['an empty success', () => new Response(null, { status: 204 }), 'rejected'],
		[
			'a check Autumn cannot decide (202)',
			() => Response.json({ allowed: true }, { status: 202 }),
			'unavailable'
		],
		['unauthorized (401)', () => providerError(401), 'rejected'],
		['forbidden (403)', () => providerError(403), 'rejected'],
		['an unknown customer (404)', () => providerError(404), 'rejected'],
		['a rate limit (429)', () => providerError(429), 'rejected'],
		['a request timeout (408)', () => providerError(408), 'unavailable'],
		['a server error (500)', () => providerError(500), 'unavailable'],
		['a gateway outage (503)', () => providerError(503), 'unavailable']
	])('maps %s', async (_, response, expected) => {
		stubFetch(async () => response());

		expect(await count()).toBe(expected);
	});

	it('maps a request that rejects to unavailable', async () => {
		stubFetch(async () => {
			throw new TypeError(`fetch failed: ${SENTINEL}`);
		});

		expect(await count()).toBe('unavailable');
	});

	it('ends a check whose headers never arrive at the deadline', async () => {
		vi.useFakeTimers();
		const fetchMock = stubFetch((_, init) => untilAborted(init.signal));
		let settled: UsageCheckOutcome | undefined;
		void count().then((outcome) => (settled = outcome));

		await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
		expect(settled).toBeUndefined();
		await vi.advanceTimersByTimeAsync(1);

		expect(settled).toBe('unavailable');
		expect(fetchMock.mock.calls[0]![1].signal?.aborted).toBe(true);
	});

	it('gives headers and body one deadline together', async () => {
		vi.useFakeTimers();
		stubFetch(
			(_, init) =>
				new Promise((resolve) => setTimeout(() => resolve(stallingBody(init.signal)), 5000))
		);
		let settled: UsageCheckOutcome | undefined;
		void count().then((outcome) => (settled = outcome));

		await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
		expect(settled).toBeUndefined();
		await vi.advanceTimersByTimeAsync(1);

		expect(settled).toBe('unavailable');
	});

	it('aborts the request of a refused response before returning', async () => {
		const fetchMock = stubFetch(async () => new Response(new ReadableStream(), { status: 429 }));

		expect(await count()).toBe('rejected');
		expect(fetchMock.mock.calls[0]![1].signal?.aborted).toBe(true);
	});

	it('refuses a redirect instead of taking the answer of its target', async () => {
		const paths: Array<string | undefined> = [];
		const server = createServer((request, response) => {
			paths.push(request.url);
			if (request.url === '/v1/check') {
				response.writeHead(307, { Location: '/allowed' }).end();
			} else {
				response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"allowed":true}');
			}
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		const { port } = server.address() as AddressInfo;
		const send = globalThis.fetch;
		stubFetch((url, init) =>
			send(url.replace('https://api.useautumn.com', `http://127.0.0.1:${port}`), init)
		);

		try {
			expect(await count()).toBe('rejected');
			expect(paths).toEqual(['/v1/check']);
		} finally {
			await new Promise((resolve) => server.close(resolve));
		}
	});

	it('fails closed without a request when the key cannot be sent as a header', async () => {
		vi.stubEnv('AUTUMN_SECRET_KEY', 'am_sk_first_line\nsecond_line');
		const fetchMock = stubFetch(async () => checkBody(true));

		expect(await count()).toBe('denied');
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('fails closed without a request when billing is misconfigured', async () => {
		vi.stubEnv('AUTUMN_SECRET_KEY', 'am_sk_local_e2e_dummy');
		const fetchMock = stubFetch(async () => checkBody(true));

		expect(await count()).toBe('denied');
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('logs one line per check with its class, and an auth refusal as an error', async () => {
		vi.restoreAllMocks();
		const info = vi.spyOn(console, 'info').mockImplementation(() => {});
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});

		stubFetch(async () => checkBody(true));
		await count();
		stubFetch(async () => providerError(503));
		await count();
		stubFetch(async () => providerError(401));
		await count();

		const line = (outcome: string, cause?: string) => ({
			code: 'autumn_check',
			feature: 'messages',
			outcome,
			cause,
			ms: expect.any(Number)
		});
		expect(info.mock.calls).toEqual([[line('counted')]]);
		expect(warn.mock.calls).toEqual([[line('unavailable', 'server_error')]]);
		expect(error.mock.calls).toEqual([[line('rejected', 'auth')]]);
	});

	it('keeps provider text out of every log line', async () => {
		vi.useFakeTimers();
		const logs = captureLogs();
		const responses: FetchStub[] = [
			...[401, 403, 404, 408, 429, 503].map(
				(status): FetchStub =>
					async () =>
						new Response(`{"message":"${SENTINEL}"}`, { status, statusText: SENTINEL })
			),
			async () => new Response(`{"allowed":${SENTINEL}`),
			async () => {
				throw new Error(SENTINEL);
			},
			(_, init) => untilAborted(init.signal),
			async (_, init) => stallingBody(init.signal)
		];

		for (const respond of responses) {
			stubFetch(respond);
			const pending = count();
			await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
			await pending;
		}

		expect(logs).toHaveLength(responses.length);
		expect(logs.join('\n')).not.toContain(SENTINEL);
	});
});

describe('checkUsage', () => {
	beforeEach(() => {
		captureLogs();
	});

	it('asks for access without counting usage', async () => {
		const fetchMock = stubFetch(async () => checkBody(true));

		expect(await checkUsage({ customerId: 'user_1', featureId: 'ai_chat_messages' })).toBe(
			'allowed'
		);
		expect(fetchMock.mock.calls[0]![1].body).toBe(
			JSON.stringify({ customer_id: 'user_1', feature_id: 'ai_chat_messages' })
		);
	});

	it.each<[string, () => Response, string]>([
		['a definitive denial', () => checkBody(false), 'denied'],
		['a rate limit', () => providerError(429), 'rejected'],
		['an outage', () => providerError(503), 'unavailable']
	])('reports %s', async (_, response, expected) => {
		stubFetch(async () => response());

		expect(await checkUsage({ customerId: 'user_1', featureId: 'ai_chat_messages' })).toBe(
			expected
		);
	});
});

describe('refundUsage', () => {
	const refund = (value?: number) =>
		refundUsage({ customerId: 'user_1', featureId: 'ai_chat_messages', value });

	it('posts a negative usage event with the Autumn API contract and a signal', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const fetchMock = stubFetch(async () => new Response(null, { status: 204 }));

		expect(await refund()).toEqual({ status: 'refunded' });

		expect(fetchMock).toHaveBeenCalledOnce();
		const [url, init] = fetchMock.mock.calls[0]!;
		expect(url).toBe('https://api.useautumn.com/v1/track');
		expect(init).toMatchObject({
			method: 'POST',
			headers: {
				Authorization: `Bearer ${SECRET}`,
				'Content-Type': 'application/json',
				'x-api-version': '1.2'
			},
			body: JSON.stringify({ customer_id: 'user_1', feature_id: 'ai_chat_messages', value: -1 })
		});
		expect(init.signal).toBeInstanceOf(AbortSignal);
		expect(error).not.toHaveBeenCalled();
	});

	it('accepts a track answered with a JSON body without reading it', async () => {
		const response = Response.json({ id: 'evt_1', code: 'event_received' });
		stubFetch(async () => response);

		expect(await refund()).toEqual({ status: 'refunded' });
		expect(response.bodyUsed).toBe(false);
	});

	it('does not read or log a provider-controlled non-2xx body', async () => {
		const response = new Response(SENTINEL, { status: 503 });
		stubFetch(async () => response);
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});

		const outcome = await refund(2);

		expect(outcome).toEqual({ status: 'failed', cause: 'server_error' });
		expect(response.bodyUsed).toBe(false);
		expect(error).toHaveBeenCalledExactlyOnceWith({
			code: 'autumn_refund_failed',
			feature: 'ai_chat_messages',
			cause: 'server_error'
		});
	});

	it('does not log a raw thrown fetch failure or mask the caller failure', async () => {
		const transportError = new Error(`raw transport failure ${SENTINEL}`);
		stubFetch(async () => {
			throw transportError;
		});
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});

		await expect(refund(2)).resolves.toEqual({ status: 'failed', cause: 'network' });

		expect(error.mock.calls.flat()).not.toContain(transportError);
		expect(inspect(error.mock.calls, { depth: 8 })).not.toContain(SENTINEL);
	});

	it('ends a refund whose headers never arrive at the deadline', async () => {
		vi.useFakeTimers();
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const fetchMock = stubFetch((_, init) => untilAborted(init.signal));

		const pending = refund();
		await vi.advanceTimersByTimeAsync(TIMEOUT_MS);

		expect(await pending).toEqual({ status: 'failed', cause: 'timeout' });
		expect(fetchMock.mock.calls[0]![1].signal?.aborted).toBe(true);
	});
});
