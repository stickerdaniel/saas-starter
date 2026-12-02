// @vitest-environment node
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
	appEntryName,
	failedAppRequest,
	formatSignUpFailure,
	readPreviewIdentity,
	responseFacts,
	suspectAppResponse
} from '../e2e/utils/request-evidence';

const BYPASS_SECRET = 'bypass-secret-5f0c';
const BYPASS = {
	'CF-Access-Client-Id': 'client-id-77e1',
	'CF-Access-Client-Secret': BYPASS_SECRET
};
const EMAIL = 'test-user-run-w0@e2e.example.com';
const FAILED_AT = new Date('2026-12-02T01:23:05.000Z');
const SUCCEEDED_AT = new Date('2026-12-02T01:23:04.000Z');

// The headers an edge 404 and a proxied Better Auth answer carried, plus an
// echo of the bypass secret that must never reach the message.
const ROUTES: Record<string, (request: IncomingMessage, response: ServerResponse) => void> = {
	'/api/auth/sign-up/email': (request, response) => {
		response.writeHead(404, {
			'cf-ray': '9a7e4c1f2b3d-PDX',
			server: 'cloudflare',
			'content-length': '0',
			'x-echo-secret': String(request.headers['cf-access-client-secret']),
			'set-cookie': `__Secure-session=${BYPASS_SECRET}`
		});
		response.end();
	},
	'/api/auth/sign-up/ok': (_request, response) => {
		response.writeHead(200, {
			'cf-ray': '9a7e4c1e0a1b-PDX',
			server: 'cloudflare',
			'content-type': 'application/json',
			'x-preview-source-sha': '2641f7b6',
			'x-preview-build-uuid': 'af02cb78-33ba-40b7-955e-90c69d6381fb',
			'x-preview-auth-upstream': 'valuable-reindeer-521.eu-west-1.convex.site'
		});
		response.end('{"token":"session-token-9d2a"}');
	},
	'/moved': (_request, response) => {
		response.writeHead(302, { location: '/api/auth/sign-up/ok?state=private-state' });
		response.end();
	},
	'/_app/version.json': (_request, response) => {
		response.writeHead(200, { 'content-type': 'application/json', 'cf-ray': '9a7e4c20aaaa-PDX' });
		response.end('{"version":"2641f7b6"}');
	},
	'/.well-known/e2e-config.json': (_request, response) => {
		response.writeHead(200, { 'content-type': 'application/json' });
		response.end(
			JSON.stringify({
				convexUrl: 'https://valuable-reindeer-521.eu-west-1.convex.cloud',
				convexSiteUrl: 'https://valuable-reindeer-521.eu-west-1.convex.site',
				sourceSha: '2641f7b6',
				buildUuid: 'af02cb78-33ba-40b7-955e-90c69d6381fb',
				generatedAt: '2026-12-02T01:21:00.000Z',
				secret: BYPASS_SECRET
			})
		);
	}
};

let origin = '';
const server = createServer((request, response) => {
	const route = ROUTES[new URL(request.url ?? '/', 'http://localhost').pathname];
	if (route) return route(request, response);
	response.writeHead(404);
	response.end();
});

beforeAll(async () => {
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
	await new Promise<void>((resolve, reject) =>
		server.close((error) => (error ? reject(error) : resolve()))
	);
});

const signUp = (path: string) => fetch(`${origin}${path}`, { method: 'POST', headers: BYPASS });

describe('formatSignUpFailure', () => {
	it('names the answering layer, the preview identity and the last success', async () => {
		const success = responseFacts(await signUp('/moved'), SUCCEEDED_AT);
		const failed = await signUp('/api/auth/sign-up/email');
		const message = formatSignUpFailure({
			email: EMAIL,
			response: responseFacts(failed, FAILED_AT),
			body: await failed.text(),
			identity: await readPreviewIdentity(origin, BYPASS),
			lastSuccess: success
		});
		expect(message.replaceAll(origin, 'https://preview.example')).toBe(
			[
				`Sign-up of ${EMAIL} failed: HTTP 404 `,
				'  response: 2026-12-02T01:23:05.000Z HTTP 404 https://preview.example/api/auth/sign-up/email redirected=false cf-ray=9a7e4c1f2b3d-PDX server=cloudflare content-type=- content-length=0 x-preview-source-sha=- x-preview-build-uuid=- x-preview-auth-upstream=-',
				'  preview identity after the failure:',
				'    /_app/version.json HTTP 200 cf-ray=9a7e4c20aaaa-PDX {"version":"2641f7b6"}',
				'    /.well-known/e2e-config.json HTTP 200 cf-ray=- {"convexUrl":"https://valuable-reindeer-521.eu-west-1.convex.cloud","convexSiteUrl":"https://valuable-reindeer-521.eu-west-1.convex.site","sourceSha":"2641f7b6","buildUuid":"af02cb78-33ba-40b7-955e-90c69d6381fb","generatedAt":"2026-12-02T01:21:00.000Z"}',
				'  last successful sign-up in this worker: 2026-12-02T01:23:04.000Z HTTP 200 https://preview.example/api/auth/sign-up/ok redirected=true cf-ray=9a7e4c1e0a1b-PDX server=cloudflare content-type=application/json content-length=- x-preview-source-sha=2641f7b6 x-preview-build-uuid=af02cb78-33ba-40b7-955e-90c69d6381fb x-preview-auth-upstream=valuable-reindeer-521.eu-west-1.convex.site'
			].join('\n')
		);
		for (const secret of [BYPASS_SECRET, 'client-id-77e1', 'session-token-9d2a', 'private-state'])
			expect(message).not.toContain(secret);
	});

	it('keeps the sign-up error when the identity reads fail', async () => {
		const failed = await signUp('/api/auth/sign-up/email');
		const identity = await readPreviewIdentity(origin, BYPASS, async (url) => {
			if (String(url).endsWith('version.json')) throw new TypeError('fetch failed');
			return new Response('<html>Not Found</html>', { status: 404 });
		});
		const message = formatSignUpFailure({
			email: EMAIL,
			response: responseFacts(failed, FAILED_AT),
			body: await failed.text(),
			identity,
			lastSuccess: null
		});
		expect(message.split('\n')).toEqual([
			`Sign-up of ${EMAIL} failed: HTTP 404 `,
			expect.stringContaining('  response: 2026-12-02T01:23:05.000Z HTTP 404 '),
			'  preview identity after the failure:',
			'    /_app/version.json read failed: fetch failed',
			'    /.well-known/e2e-config.json HTTP 404 cf-ray=- not JSON: "<html>Not Found</html>"',
			'  last successful sign-up in this worker: none'
		]);
	});
});

describe('/_app/ request records', () => {
	const entry = 'app.DmCEZj0N.js';
	const headersOf = (response: Response) => response.headers;

	it('reads the app entry from its immutable URL', () => {
		expect(appEntryName(`${origin}/_app/immutable/entry/${entry}`)).toBe(entry);
		expect(appEntryName(`${origin}/_app/immutable/entry/start.B1.js`)).toBeNull();
		expect(appEntryName(`${origin}/_app/immutable/chunks/${entry}`)).toBeNull();
	});

	it('records an error status and a .js file served as something else', () => {
		const chunk = `${origin}/_app/immutable/nodes/33.Btkqf8uo.js`;
		const edge404 = new Response(null, {
			status: 404,
			headers: { 'cf-ray': '9a7e4c1f2b3d-PDX', 'content-type': 'text/html' }
		});
		const htmlFallback = new Response('<html></html>', {
			headers: { 'content-type': 'text/html; charset=utf-8' }
		});
		expect(suspectAppResponse(chunk, 404, headersOf(edge404), entry)).toBe(
			`HTTP 404 /_app/immutable/nodes/33.Btkqf8uo.js content-type=text/html cf-ray=9a7e4c1f2b3d-PDX entry=${entry}`
		);
		expect(suspectAppResponse(chunk, 200, headersOf(htmlFallback), null)).toBe(
			'HTTP 200 /_app/immutable/nodes/33.Btkqf8uo.js content-type=text/html; charset=utf-8 cf-ray=- entry=-'
		);
	});

	it('records a request that got no response', () => {
		expect(
			failedAppRequest(`${origin}/_app/immutable/nodes/33.Btkqf8uo.js`, 'net::ERR_ABORTED', entry)
		).toBe(`failed net::ERR_ABORTED /_app/immutable/nodes/33.Btkqf8uo.js entry=${entry}`);
	});

	it('ignores served JavaScript and requests outside /_app/', () => {
		const served = new Response('export {}', {
			headers: { 'content-type': 'text/javascript; charset=utf-8' }
		});
		const json = new Response('{}', { headers: { 'content-type': 'application/json' } });
		expect(
			suspectAppResponse(`${origin}/_app/immutable/chunks/a.js`, 200, headersOf(served), entry)
		).toBeNull();
		expect(
			suspectAppResponse(`${origin}/_app/version.json`, 200, headersOf(json), entry)
		).toBeNull();
		expect(
			suspectAppResponse(`${origin}/api/auth/session`, 500, headersOf(json), entry)
		).toBeNull();
		expect(failedAppRequest(`${origin}/favicon.ico`, 'net::ERR_FAILED', entry)).toBeNull();
	});
});
