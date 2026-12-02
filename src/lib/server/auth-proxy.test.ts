// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { RequestEvent, RequestHandler } from '@sveltejs/kit';
import { identifiedAuthRouteHandlers, isAbortError, proxyAuthRequest } from './auth-proxy';

function makeEvent(signal?: AbortSignal): RequestEvent {
	return {
		request: new Request('http://localhost/api/auth/get-session', signal ? { signal } : undefined)
	} as RequestEvent;
}

describe('isAbortError', () => {
	it('detects a direct AbortError', () => {
		expect(isAbortError(new DOMException('aborted', 'AbortError'))).toBe(true);
	});

	it('detects an AbortError wrapped as a cause', () => {
		const err = new TypeError('fetch failed', { cause: new DOMException('aborted', 'AbortError') });
		expect(isAbortError(err)).toBe(true);
	});

	it('ignores unrelated errors and non-errors', () => {
		expect(isAbortError(new TypeError('connection refused'))).toBe(false);
		expect(isAbortError('aborted')).toBe(false);
		expect(isAbortError(undefined)).toBe(false);
	});
});

describe('proxyAuthRequest', () => {
	it('returns 499 when the handler throws an AbortError', async () => {
		const handler: RequestHandler = async () => {
			throw new DOMException('aborted', 'AbortError');
		};
		const res = await proxyAuthRequest(handler, makeEvent());
		expect(res.status).toBe(499);
	});

	it('returns 499 when the request signal is already aborted', async () => {
		const controller = new AbortController();
		controller.abort();
		const handler: RequestHandler = async () => {
			throw new Error('socket hang up');
		};
		const res = await proxyAuthRequest(handler, makeEvent(controller.signal));
		expect(res.status).toBe(499);
	});

	it('rethrows a genuine upstream failure without logging its path', async () => {
		const consoles = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
			vi.spyOn(console, level).mockImplementation(() => {})
		);
		const failure = new TypeError('upstream exploded');
		const handler: RequestHandler = async () => {
			throw failure;
		};
		const event = {
			request: new Request('http://localhost/api/auth/reset-password/token-sentinel-4b1d')
		} as RequestEvent;

		await expect(proxyAuthRequest(handler, event)).rejects.toBe(failure);
		// handleError reports the rethrown failure with fixed fields.
		expect(consoles.flatMap((spy) => spy.mock.calls)).toEqual([]);
		for (const spy of consoles) spy.mockRestore();
	});

	it('passes a successful response through with rebuilt headers', async () => {
		const handler: RequestHandler = async () =>
			new Response('{"ok":true}', {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		const res = await proxyAuthRequest(handler, makeEvent());
		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toBe('application/json');
		expect(await res.text()).toBe('{"ok":true}');
	});

	it('answers a browser navigation with a 302 when Better Auth returns its JSON redirect', async () => {
		const handler: RequestHandler = async () =>
			new Response('{"redirect":true,"url":"/signin?client_id=a"}', {
				status: 200,
				headers: { 'content-type': 'application/json', 'set-cookie': 'state=1; Path=/' }
			});
		const event = {
			request: new Request('http://localhost/api/auth/oauth2/authorize?client_id=a', {
				headers: { 'sec-fetch-mode': 'navigate' }
			})
		} as RequestEvent;
		const res = await proxyAuthRequest(handler, event);
		expect(res.status).toBe(302);
		expect(res.headers.get('location')).toBe('/signin?client_id=a');
		expect(res.headers.get('set-cookie')).toBe('state=1; Path=/');
		expect(await res.text()).toBe('');
	});

	it('keeps the JSON redirect for a fetch from the page', async () => {
		const handler: RequestHandler = async () =>
			new Response('{"redirect":true,"url":"/oauth/consent"}', {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		const event = {
			request: new Request('http://localhost/api/auth/sign-in/email', {
				method: 'POST',
				headers: { 'sec-fetch-mode': 'cors' }
			})
		} as RequestEvent;
		const res = await proxyAuthRequest(handler, event);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ redirect: true, url: '/oauth/consent' });
	});
});

describe('identified auth route handlers', () => {
	const convexSiteUrl = 'https://valuable-reindeer-521.eu-west-1.convex.site';
	const upstream = ['x-preview-auth-upstream', 'valuable-reindeer-521.eu-west-1.convex.site'];
	const buildUuid = 'af02cb78-33ba-40b7-955e-90c69d6381fb';
	const sourceSha = '2641f7b6c0ffee2641f7b6c0ffee2641f7b6c0ff';
	const discovery = (fields: Record<string, string>) =>
		JSON.stringify(
			{
				convexUrl: 'https://valuable-reindeer-521.eu-west-1.convex.cloud',
				convexSiteUrl,
				...fields,
				generatedAt: '2026-12-02T01:21:00.000Z'
			},
			null,
			2
		);
	const answering =
		(status: number): RequestHandler =>
		async () =>
			new Response(status === 200 ? '{"ok":true}' : null, {
				status,
				headers: { server: 'cloudflare' }
			});
	const aborted: RequestHandler = async () => {
		throw new DOMException('aborted', 'AbortError');
	};
	const identityOf = (response: Response) =>
		[...response.headers].filter(([name]) => name.startsWith('x-preview-'));
	const answers = async (raw: RequestHandler, discoveryText: unknown) => {
		const { GET, POST } = identifiedAuthRouteHandlers(
			{ GET: raw, POST: raw },
			discoveryText,
			convexSiteUrl
		);
		return [await GET(makeEvent()), await POST(makeEvent())];
	};

	it.each([
		['a 200', answering(200), 200],
		['an upstream 404', answering(404), 404],
		['a 499 after a client abort', aborted, 499]
	])('names the build and the Convex host on %s of GET and POST', async (_case, raw, status) => {
		for (const response of await answers(raw, discovery({ sourceSha, buildUuid }))) {
			expect(response.status).toBe(status);
			expect(identityOf(response)).toEqual([
				upstream,
				['x-preview-build-uuid', buildUuid],
				['x-preview-source-sha', sourceSha]
			]);
		}
	});

	it('names the fields a preview document has', async () => {
		const vercel = await answers(answering(404), discovery({ sourceSha: 'b'.repeat(40) }));
		expect(vercel.map(identityOf)).toEqual([
			[upstream, ['x-preview-source-sha', 'b'.repeat(40)]],
			[upstream, ['x-preview-source-sha', 'b'.repeat(40)]]
		]);
		expect((await answers(answering(404), '{}')).map(identityOf)).toEqual([[upstream], [upstream]]);
	});

	it.each([
		['a missing document', undefined],
		['an empty document', ''],
		['malformed JSON', '{"sourceSha":'],
		['a SHA with an embedded newline', discovery({ sourceSha: `${sourceSha}\nx-injected: 1` })],
		['a build UUID outside UUID form', discovery({ sourceSha, buildUuid: 'build-7' })]
	])('leaves GET and POST unchanged with %s', async (_case, text) => {
		for (const status of [200, 404]) {
			for (const response of await answers(answering(status), text)) {
				expect(response.status).toBe(status);
				expect([...response.headers]).toEqual([...(await answering(status)(makeEvent())).headers]);
			}
		}
	});
});
