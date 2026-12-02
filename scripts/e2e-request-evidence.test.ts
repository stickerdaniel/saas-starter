// @vitest-environment node
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
	appEntryName,
	failedAppRequest,
	formatSignUpFailure,
	readPreviewIdentity,
	responseFacts,
	suspectAppResponse
} from '../e2e/utils/request-evidence';

const BYPASS_VALUE = 'bypass-value-5f0c';
const BYPASS = {
	'CF-Access-Client-Id': 'client-id-77e1',
	'CF-Access-Client-Secret': BYPASS_VALUE
};
const SENTINEL = 'sentinel-value-91c4';
const EMAIL = 'test-user-run-w0@e2e.example.com';
const FAILED_AT = new Date('2026-12-02T01:23:05.000Z');
const SUCCEEDED_AT = new Date('2026-12-02T01:23:04.000Z');
const BUILD_UUID = 'af02cb78-33ba-40b7-955e-90c69d6381fb';
const SOURCE_SHA = '2641f7b6c0ffee2641f7b6c0ffee2641f7b6c0ff';
const PREVIEW_IDENTITY = {
	'x-preview-source-sha': SOURCE_SHA,
	'x-preview-build-uuid': BUILD_UUID,
	'x-preview-auth-upstream': 'valuable-reindeer-521.eu-west-1.convex.site'
};

type Route = (headers: IncomingHttpHeaders, response: ServerResponse) => void;
type Received = { path: string; headers: IncomingHttpHeaders };

function localServer() {
	const received: Received[] = [];
	let routes: Record<string, Route> = {};
	const server = createServer((request, response) => {
		const path = new URL(request.url ?? '/', 'http://localhost').pathname;
		received.push({ path, headers: request.headers });
		const route = routes[path];
		if (route) return route(request.headers, response);
		response.writeHead(404);
		response.end();
	});
	return {
		received,
		origin: '',
		serve(next: Record<string, Route>) {
			routes = next;
			received.length = 0;
		},
		async start() {
			await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
			this.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		},
		stop: () =>
			new Promise<void>((resolve, reject) =>
				server.close((error) => (error ? reject(error) : resolve()))
			)
	};
}

const preview = localServer();
const convex = localServer();

beforeAll(async () => {
	await preview.start();
	await convex.start();
});

afterAll(async () => {
	await preview.stop();
	await convex.stop();
});

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Route => {
	return (_headers, response) => {
		response.writeHead(status, { 'content-type': 'application/json', ...headers });
		response.end(JSON.stringify(body));
	};
};

const redirect =
	(location: string): Route =>
	(_headers, response) => {
		response.writeHead(302, { location, 'cf-ray': '9a7e4c2fffff-PDX' });
		response.end();
	};

const signUpRoutes: Record<string, Route> = {
	'/api/auth/sign-up/email': (headers, response) => {
		response.writeHead(404, {
			'cf-ray': '9a7e4c1f2b3d-PDX',
			server: 'cloudflare',
			'content-length': '0',
			'x-echo-value': String(headers['cf-access-client-secret']),
			'set-cookie': [`__Secure-session=${BYPASS_VALUE}`, 'state=1']
		});
		response.end();
	},
	'/api/auth/sign-up/ok': json(
		200,
		{ token: SENTINEL },
		{ 'cf-ray': '9a7e4c1e0a1b-PDX', server: 'cloudflare', ...PREVIEW_IDENTITY }
	),
	'/moved': redirect('/api/auth/sign-up/ok?state=private-state')
};

const signUp = (path: string) =>
	fetch(`${preview.origin}${path}`, { method: 'POST', headers: BYPASS });

const lines = (message: string) =>
	[
		{ origin: preview.origin, name: 'https://preview.example' },
		{ origin: convex.origin, name: 'https://convex.example' }
	]
		.sort((a, b) => b.origin.length - a.origin.length)
		.reduce((text, { origin, name }) => text.replaceAll(origin, name), message)
		.split('\n');

describe('formatSignUpFailure', () => {
	beforeEach(() => {
		convex.serve({
			'/api/auth/ok': (_headers, response) => {
				response.writeHead(404, {
					'content-length': '0',
					'convex-usher': 'usher',
					via: '1.1 Caddy'
				});
				response.end();
			}
		});
	});

	it('names the answering layer, the preview identity, the auth route and the last success', async () => {
		preview.serve({
			...signUpRoutes,
			'/_app/version.json': json(200, { version: SOURCE_SHA }, { 'cf-ray': '9a7e4c20aaaa-PDX' }),
			'/.well-known/e2e-config.json': json(200, {
				convexUrl: `https://valuable-reindeer-521.eu-west-1.convex.cloud/?token=${SENTINEL}`,
				convexSiteUrl: `${convex.origin}/?token=${SENTINEL}`,
				sourceSha: SOURCE_SHA,
				buildUuid: BUILD_UUID,
				generatedAt: '2026-12-02T01:21:00.000Z',
				extra: BYPASS_VALUE
			}),
			'/api/auth/ok': json(
				200,
				{ ok: true },
				{ 'cf-ray': '9a7e4c21bbbb-PDX', server: 'cloudflare', ...PREVIEW_IDENTITY }
			)
		});
		const success = responseFacts(await signUp('/moved'), SUCCEEDED_AT);
		const failed = await signUp('/api/auth/sign-up/email');
		const message = formatSignUpFailure({
			email: EMAIL,
			response: responseFacts(failed, FAILED_AT),
			body: await failed.text(),
			identity: await readPreviewIdentity(preview.origin, BYPASS),
			lastSuccess: success
		});
		const identity = `x-preview-source-sha=${SOURCE_SHA} x-preview-build-uuid=${BUILD_UUID} x-preview-auth-upstream=valuable-reindeer-521.eu-west-1.convex.site`;
		expect(lines(message)).toEqual([
			`Sign-up of ${EMAIL} failed: HTTP 404 `,
			'  response: 2026-12-02T01:23:05.000Z HTTP 404 https://preview.example/api/auth/sign-up/email redirected=false cf-ray=9a7e4c1f2b3d-PDX server=cloudflare content-type=- content-length=0 x-preview-source-sha=- x-preview-build-uuid=- x-preview-auth-upstream=-',
			'  response header names: cf-ray connection content-length date keep-alive server set-cookie x-echo-value',
			'  preview identity after the failure:',
			`    /_app/version.json HTTP 200 cf-ray=9a7e4c20aaaa-PDX version=${SOURCE_SHA}`,
			`    /.well-known/e2e-config.json HTTP 200 cf-ray=- sourceSha=${SOURCE_SHA} buildUuid=${BUILD_UUID} convexUrl=https://valuable-reindeer-521.eu-west-1.convex.cloud convexSiteUrl=https://convex.example`,
			`    /api/auth/ok HTTP 200 cf-ray=9a7e4c21bbbb-PDX server=cloudflare content-type=application/json content-length=- ${identity} ok-body=true`,
			'    https://convex.example/api/auth/ok HTTP 404 header names: connection content-length convex-usher date keep-alive via',
			`  last successful sign-up in this worker: 2026-12-02T01:23:04.000Z HTTP 200 https://preview.example/api/auth/sign-up/ok redirected=true cf-ray=9a7e4c1e0a1b-PDX server=cloudflare content-type=application/json content-length=- ${identity}`
		]);
		for (const secret of [BYPASS_VALUE, 'client-id-77e1', SENTINEL, 'private-state'])
			expect(message).not.toContain(secret);
		expect(convex.received.map(({ path, headers }) => [path, Object.keys(headers)])).toEqual([
			[
				'/api/auth/ok',
				expect.not.arrayContaining(['cf-access-client-id', 'cf-access-client-secret'])
			]
		]);
		expect(JSON.stringify(convex.received)).not.toContain(BYPASS_VALUE);
	});

	it('keeps the sign-up error when every identity read fails', async () => {
		preview.serve(signUpRoutes);
		const failed = await signUp('/api/auth/sign-up/email');
		const identity = await readPreviewIdentity(preview.origin, BYPASS, async (url) => {
			if (url.pathname === '/_app/version.json')
				throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
			if (url.pathname === '/api/auth/ok') throw new DOMException('timed out', 'TimeoutError');
			return new Response('<html>Not Found</html>', {
				status: 404,
				headers: { 'content-type': 'text/html' }
			});
		});
		const message = formatSignUpFailure({
			email: EMAIL,
			response: responseFacts(failed, FAILED_AT),
			body: await failed.text(),
			identity,
			lastSuccess: null
		});
		expect(lines(message).slice(3)).toEqual([
			'  preview identity after the failure:',
			'    /_app/version.json read failed: TypeError: fetch failed cause=ECONNRESET',
			'    /.well-known/e2e-config.json HTTP 404 cf-ray=- body=not-json 22 bytes content-type=text/html',
			'    /api/auth/ok read failed: TimeoutError: timed out',
			'    Convex /api/auth/ok skipped: the discovery read gave no valid convexSiteUrl',
			'  last successful sign-up in this worker: none'
		]);
		expect(lines(message)[0]).toBe(`Sign-up of ${EMAIL} failed: HTTP 404 `);
	});

	it('prints the shape of an identity body that is no JSON object, never its text', async () => {
		const identity = await readPreviewIdentity(preview.origin, BYPASS, async (url) => {
			if (url.pathname === '/_app/version.json')
				return new Response(JSON.stringify(SENTINEL), {
					headers: { 'content-type': 'application/json' }
				});
			if (url.pathname === '/api/auth/ok') return new Response('[true]');
			return new Response(`{"sourceSha":"${SENTINEL}`, {
				headers: { 'content-type': 'application/json' }
			});
		});
		expect(identity).toEqual([
			'/_app/version.json HTTP 200 cf-ray=- body=json-string 21 bytes content-type=application/json',
			'/.well-known/e2e-config.json HTTP 200 cf-ray=- body=not-json 33 bytes content-type=application/json',
			'/api/auth/ok HTTP 200 cf-ray=- server=- content-type=text/plain;charset=UTF-8 content-length=- x-preview-source-sha=- x-preview-build-uuid=- x-preview-auth-upstream=- ok-body=false',
			'Convex /api/auth/ok skipped: the discovery read gave no valid convexSiteUrl'
		]);
		expect(identity.join('\n')).not.toContain(SENTINEL);
	});

	it('marks identity fields outside their form', async () => {
		const identity = await readPreviewIdentity(preview.origin, BYPASS, async (url) =>
			url.pathname === '/.well-known/e2e-config.json'
				? Response.json({
						sourceSha: `${SOURCE_SHA}\n${SENTINEL}`,
						buildUuid: SENTINEL,
						convexUrl: `javascript:${SENTINEL}`
					})
				: Response.json({})
		);
		expect(identity.slice(0, 2)).toEqual([
			'/_app/version.json HTTP 200 cf-ray=- version=-',
			'/.well-known/e2e-config.json HTTP 200 cf-ray=- sourceSha=invalid buildUuid=invalid convexUrl=invalid convexSiteUrl=-'
		]);
		expect(identity.join('\n')).not.toContain(SENTINEL);
	});

	it('reads the preview at its own origin and follows no redirect', async () => {
		preview.serve({
			'/_app/version.json': redirect(`${convex.origin}/_app/version.json`),
			'/.well-known/e2e-config.json': redirect(`${convex.origin}/.well-known/e2e-config.json`),
			'/api/auth/ok': redirect('/signin?token=private-state')
		});
		const identity = await readPreviewIdentity(preview.origin, BYPASS);
		expect(identity.map((line) => lines(line)[0])).toEqual([
			'/_app/version.json HTTP 302 cf-ray=9a7e4c2fffff-PDX location=https://convex.example',
			'/.well-known/e2e-config.json HTTP 302 cf-ray=9a7e4c2fffff-PDX location=https://convex.example',
			'/api/auth/ok HTTP 302 cf-ray=9a7e4c2fffff-PDX location=https://preview.example',
			'Convex /api/auth/ok skipped: the discovery read gave no valid convexSiteUrl'
		]);
		expect(
			preview.received.map(({ path, headers }) => [path, headers['cf-access-client-secret']]).sort()
		).toEqual([
			['/.well-known/e2e-config.json', BYPASS_VALUE],
			['/_app/version.json', BYPASS_VALUE],
			['/api/auth/ok', BYPASS_VALUE]
		]);
		expect(convex.received).toEqual([]);
	});
});

describe('/_app/ request records', () => {
	const entry = 'app.DmCEZj0N.js';
	const chunk = 'https://preview.example/_app/immutable/nodes/33.Btkqf8uo.js';
	const response = (url: string, status: number, headers: Record<string, string>) => ({
		url: () => url,
		status: () => status,
		headers: () => headers
	});

	it('reads the app entry from its immutable URL', () => {
		expect(appEntryName(`https://preview.example/_app/immutable/entry/${entry}`)).toBe(entry);
		expect(appEntryName('https://preview.example/_app/immutable/entry/start.B1.js')).toBeNull();
		expect(appEntryName(`https://preview.example/_app/immutable/chunks/${entry}`)).toBeNull();
	});

	it('records an error status of JavaScript with repeated cookies', () => {
		const edge404 = response(chunk, 404, {
			'content-type': 'text/javascript',
			'cf-ray': '9a7e4c1f2b3d-PDX',
			'set-cookie': 'a=1\nb=2'
		});
		expect(suspectAppResponse(edge404, entry)).toBe(
			`HTTP 404 /_app/immutable/nodes/33.Btkqf8uo.js content-type=text/javascript cf-ray=9a7e4c1f2b3d-PDX entry=${entry}`
		);
	});

	it('records a .js file served without a JavaScript MIME type', () => {
		for (const contentType of ['text/not-javascript', 'text/html; charset=utf-8'])
			expect(suspectAppResponse(response(chunk, 200, { 'content-type': contentType }), null)).toBe(
				`HTTP 200 /_app/immutable/nodes/33.Btkqf8uo.js content-type=${contentType} cf-ray=- entry=-`
			);
		expect(suspectAppResponse(response(chunk, 200, {}), null)).toBe(
			'HTTP 200 /_app/immutable/nodes/33.Btkqf8uo.js content-type=- cf-ray=- entry=-'
		);
	});

	it('accepts every spelling of a JavaScript MIME type', () => {
		for (const contentType of [
			'text/ecmascript',
			'application/javascript; charset=utf-8',
			' Text/JavaScript ;charset=UTF-8',
			'application/x-javascript'
		])
			expect(
				suspectAppResponse(response(chunk, 200, { 'content-type': contentType }), entry)
			).toBeNull();
	});

	it('records a request that got no response', () => {
		const request = { url: () => chunk, failure: () => ({ errorText: 'net::ERR_ABORTED' }) };
		expect(failedAppRequest(request, entry)).toBe(
			`failed net::ERR_ABORTED /_app/immutable/nodes/33.Btkqf8uo.js entry=${entry}`
		);
	});

	it('reads no header of a response outside /_app/', () => {
		const unreadable = {
			url: () => 'https://preview.example/api/auth/session',
			status: () => 500,
			headers: (): Record<string, string> => {
				throw new TypeError('headers read');
			}
		};
		expect(suspectAppResponse(unreadable, entry)).toBeNull();
		expect(
			suspectAppResponse(
				response('https://preview.example/_app/version.json', 200, {
					'content-type': 'application/json'
				}),
				entry
			)
		).toBeNull();
		const favicon = {
			url: () => 'https://preview.example/favicon.ico',
			failure: () => ({ errorText: 'net::ERR_FAILED' })
		};
		expect(failedAppRequest(favicon, entry)).toBeNull();
	});
});
