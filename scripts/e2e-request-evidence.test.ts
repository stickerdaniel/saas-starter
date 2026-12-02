// @vitest-environment node
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
	appEntryName,
	failedAppRequest,
	formatAppRequests,
	formatSignUpFailure,
	readPreviewIdentity,
	responseFacts,
	signUpBodyFacts,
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
	(location: string | null, status = 302): Route =>
	(_headers, response) => {
		response.writeHead(status, {
			...(location === null ? {} : { location }),
			'cf-ray': 'a637c2715c7f0e0c-TPE'
		});
		response.end();
	};

const signUpRoutes: Record<string, Route> = {
	'/api/auth/sign-up/email': (headers, response) => {
		response.writeHead(404, {
			'cf-ray': 'a637c2715c7f0e0c-TPE',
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
		{ 'cf-ray': 'a637c225cd4a5793-TPE', server: 'cloudflare', ...PREVIEW_IDENTITY }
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
	it('names the answering layer, the preview identity, the auth route and the last success', async () => {
		preview.serve({
			...signUpRoutes,
			'/_app/version.json': json(
				200,
				{ version: SOURCE_SHA },
				{ 'cf-ray': 'a637c21fefb80ff1-TPE' }
			),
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
				{ 'cf-ray': 'a637c225cd4a5793-TPE', server: 'cloudflare', ...PREVIEW_IDENTITY }
			)
		});
		convex.serve({});
		const success = responseFacts(await signUp('/moved'), SUCCEEDED_AT);
		const failed = await signUp('/api/auth/sign-up/email');
		const message = formatSignUpFailure({
			email: EMAIL,
			response: responseFacts(failed, FAILED_AT),
			body: await signUpBodyFacts(failed),
			identity: await readPreviewIdentity(preview.origin, BYPASS),
			lastSuccess: success,
			secrets: Object.values(BYPASS)
		});
		const identity = `x-preview-source-sha=${SOURCE_SHA} x-preview-build-uuid=${BUILD_UUID} x-preview-auth-upstream=valuable-reindeer-521.eu-west-1.convex.site`;
		expect(lines(message)).toEqual([
			`Sign-up of ${EMAIL} failed: HTTP 404 body=empty 0 bytes content-type=-`,
			'  response: 2026-12-02T01:23:05.000Z HTTP 404 https://preview.example/api/auth/sign-up/email redirected=false cf-ray=a637c2715c7f0e0c-TPE server=cloudflare content-type=- content-length=0 x-preview-source-sha=- x-preview-build-uuid=- x-preview-auth-upstream=-',
			'  response header names: cf-ray connection content-length date keep-alive server set-cookie x-echo-value',
			'  preview identity after the failure:',
			`    /_app/version.json HTTP 200 cf-ray=a637c21fefb80ff1-TPE version=${SOURCE_SHA}`,
			`    /.well-known/e2e-config.json HTTP 200 cf-ray=- sourceSha=${SOURCE_SHA} buildUuid=${BUILD_UUID} convexUrl=https://valuable-reindeer-521.eu-west-1.convex.cloud convexSiteUrl=https://convex.example`,
			`    /api/auth/ok HTTP 200 cf-ray=a637c225cd4a5793-TPE server=cloudflare content-type=application/json content-length=- ${identity} ok-body=true`,
			`  last successful sign-up in this worker: 2026-12-02T01:23:04.000Z HTTP 200 https://preview.example/api/auth/sign-up/ok redirected=true cf-ray=a637c225cd4a5793-TPE server=cloudflare content-type=application/json content-length=- ${identity}`
		]);
		for (const secret of [BYPASS_VALUE, 'client-id-77e1', SENTINEL, 'private-state'])
			expect(message).not.toContain(secret);
		expect(convex.received).toEqual([]);
	});

	it('gives the sign-up body as its error code or its shape, never its text', async () => {
		const body = (text: string, contentType?: string) =>
			signUpBodyFacts(
				new Response(text, {
					status: 422,
					headers: contentType ? { 'content-type': contentType } : {}
				})
			);
		const validation = JSON.stringify({
			code: 'VALIDATION_ERROR',
			message: `[body.locale] Invalid type: Expected "en" but received "${SENTINEL}"`
		});
		const unreadable = new Response(
			new ReadableStream({
				start(controller) {
					controller.error(new TypeError(SENTINEL, { cause: { code: 'ECONNRESET' } }));
				}
			})
		);
		const facts = [
			await body(
				'{"code":"USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL","message":"User already exists. Use another email."}',
				'application/json'
			),
			await body(validation, 'application/json'),
			await body(
				JSON.stringify({ code: `code ${SENTINEL}`, message: SENTINEL }),
				'application/json'
			),
			await body(`<html><body>${SENTINEL}</body></html>`, `text/html; charset=utf-8; ${SENTINEL}`),
			await body('', `${SENTINEL}`),
			await signUpBodyFacts(unreadable)
		];
		expect(facts).toEqual([
			'code=USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL',
			'code=VALIDATION_ERROR',
			'body=json 67 bytes content-type=application/json',
			'body=not-json 45 bytes content-type=text/html',
			'body=empty 0 bytes content-type=invalid',
			'body unreadable: TypeError cause=ECONNRESET'
		]);
		expect(facts.join('\n')).not.toContain(SENTINEL);
	});

	it('keeps the sign-up error when every identity read fails', async () => {
		preview.serve(signUpRoutes);
		const failed = await signUp('/api/auth/sign-up/email');
		const identity = await readPreviewIdentity(preview.origin, BYPASS, async (url) => {
			if (url.pathname === '/_app/version.json')
				throw new TypeError(`fetch failed ${SENTINEL}`, { cause: { code: 'ECONNRESET' } });
			if (url.pathname === '/api/auth/ok')
				throw Object.assign(new Error(SENTINEL, { cause: { code: SENTINEL } }), {
					name: 'TimeoutError'
				});
			return new Response(`<html>${SENTINEL}</html>`, {
				status: 404,
				headers: { 'content-type': 'text/html' }
			});
		});
		const message = formatSignUpFailure({
			email: EMAIL,
			response: responseFacts(failed, FAILED_AT),
			body: await signUpBodyFacts(failed),
			identity,
			lastSuccess: null,
			secrets: Object.values(BYPASS)
		});
		expect(lines(message).slice(3)).toEqual([
			'  preview identity after the failure:',
			'    /_app/version.json read failed: TypeError cause=ECONNRESET',
			'    /.well-known/e2e-config.json HTTP 404 cf-ray=- body=not-json 32 bytes content-type=text/html',
			'    /api/auth/ok read failed: TimeoutError',
			'  last successful sign-up in this worker: none'
		]);
		expect(lines(message)[0]).toBe(
			`Sign-up of ${EMAIL} failed: HTTP 404 body=empty 0 bytes content-type=-`
		);
		expect(message).not.toContain(SENTINEL);
	});

	it('prints no bypass value that a response returns in the form of a field', async () => {
		const secret = 'Bypass.Value-5f0c';
		const code = 'BYPASS_CODE_5F0C';
		const spaced = 'bypass value 5f0c';
		const bypass = { 'x-vercel-protection-bypass': secret, 'x-vercel-set-bypass-cookie': code };
		const echo = () =>
			Response.json(
				{ ok: true, code, convexUrl: `https://${secret}/`, convexSiteUrl: `https://${code}` },
				{
					status: 404,
					headers: {
						server: secret,
						'content-type': `application/${secret}`,
						'x-preview-auth-upstream': secret
					}
				}
			);
		const message = formatSignUpFailure({
			email: EMAIL,
			response: {
				...responseFacts(echo(), FAILED_AT),
				url: `https://preview.example/${encodeURIComponent(spaced)}`
			},
			body: await signUpBodyFacts(echo()),
			identity: await readPreviewIdentity(preview.origin, bypass, async () => echo()),
			lastSuccess: responseFacts(echo(), SUCCEEDED_AT),
			secrets: [...Object.values(bypass), spaced, '']
		});
		const response = `[redacted] [redacted] content-length=- x-preview-source-sha=- x-preview-build-uuid=- [redacted]`;
		expect(message.split('\n')).toEqual([
			`Sign-up of ${EMAIL} failed: HTTP 404 [redacted]`,
			`  response: 2026-12-02T01:23:05.000Z HTTP 404 [redacted] redirected=false cf-ray=- ${response}`,
			'  response header names: content-type server x-preview-auth-upstream',
			'  preview identity after the failure:',
			`    /_app/version.json HTTP 404 cf-ray=- version=-`,
			`    /.well-known/e2e-config.json HTTP 404 cf-ray=- sourceSha=- buildUuid=- [redacted] [redacted]`,
			`    /api/auth/ok HTTP 404 cf-ray=- ${response} ok-body=true`,
			`  last successful sign-up in this worker: 2026-12-02T01:23:04.000Z HTTP 404 - redirected=false cf-ray=- ${response}`
		]);
		const unredacted = formatSignUpFailure({
			email: EMAIL,
			response: responseFacts(echo(), FAILED_AT),
			body: await signUpBodyFacts(echo()),
			identity: [],
			lastSuccess: null,
			secrets: []
		});
		expect(unredacted).toContain(`server=${secret}`);
		expect(unredacted).toContain(`code=${code}`);
	});

	it('keeps the sign-up error with a value of 48,000 characters', async () => {
		const failed = new Response(null, { status: 404, headers: { server: 'cloudflare' } });
		const message = formatSignUpFailure({
			email: EMAIL,
			response: responseFacts(failed, FAILED_AT),
			body: await signUpBodyFacts(failed),
			identity: [],
			lastSuccess: null,
			secrets: ['k'.repeat(48_000)]
		});
		expect(message.split('\n').slice(0, 2)).toEqual([
			`Sign-up of ${EMAIL} failed: HTTP 404 body=empty 0 bytes content-type=-`,
			'  response: 2026-12-02T01:23:05.000Z HTTP 404 - redirected=false cf-ray=- server=cloudflare content-type=- content-length=- x-preview-source-sha=- x-preview-build-uuid=- x-preview-auth-upstream=-'
		]);
	});

	it('prints each identity field and header in its form alone, with a deadline', async () => {
		const signals: unknown[] = [];
		const identity = await readPreviewIdentity(preview.origin, BYPASS, async (url, init) => {
			signals.push(init.signal);
			if (url.pathname === '/_app/version.json') return Response.json({ version: 'dev' });
			if (url.pathname === '/api/auth/ok')
				return Response.json(
					{ ok: SENTINEL },
					{
						headers: {
							'cf-ray': SENTINEL,
							server: `cloudflare ${SENTINEL}`,
							'content-type': `${SENTINEL}; charset=utf-8`,
							'content-length': SENTINEL,
							'x-preview-source-sha': SENTINEL,
							'x-preview-build-uuid': SENTINEL,
							'x-preview-auth-upstream': `${SENTINEL}@convex.site`
						}
					}
				);
			return Response.json({
				sourceSha: `${SOURCE_SHA}\n${SENTINEL}`,
				buildUuid: SENTINEL,
				convexUrl: `javascript:${SENTINEL}`
			});
		});
		expect(identity).toEqual([
			'/_app/version.json HTTP 200 cf-ray=- version=dev',
			'/.well-known/e2e-config.json HTTP 200 cf-ray=- sourceSha=invalid buildUuid=invalid convexUrl=invalid convexSiteUrl=-',
			'/api/auth/ok HTTP 200 cf-ray=invalid server=invalid content-type=invalid content-length=invalid x-preview-source-sha=invalid x-preview-build-uuid=invalid x-preview-auth-upstream=invalid ok-body=false'
		]);
		expect(identity.join('\n')).not.toContain(SENTINEL);
		expect(signals).toEqual(Array.from({ length: 3 }, () => expect.any(AbortSignal)));
	});

	it('reads the preview at its own origin and follows no redirect', async () => {
		preview.serve({
			'/_app/version.json': redirect(`${convex.origin}/_app/version.json`),
			'/.well-known/e2e-config.json': redirect(`${convex.origin}/.well-known/e2e-config.json`),
			'/api/auth/ok': redirect(null, 304)
		});
		convex.serve({});
		const identity = await readPreviewIdentity(preview.origin, BYPASS);
		expect(identity.map((line) => lines(line)[0])).toEqual([
			'/_app/version.json HTTP 302 cf-ray=a637c2715c7f0e0c-TPE location=https://convex.example',
			'/.well-known/e2e-config.json HTTP 302 cf-ray=a637c2715c7f0e0c-TPE location=https://convex.example',
			'/api/auth/ok HTTP 304 cf-ray=a637c2715c7f0e0c-TPE location=-'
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
	const chunk = 'https://preview.example/_app/immutable/nodes/33.Btkqf8uo.js';
	const response = (url: string, status: number, headers: Record<string, string>) => ({
		url: () => url,
		status: () => status,
		headers: () => headers
	});

	it('reads the app entry from its immutable URL', () => {
		const entry = 'app.DmCEZj0N.js';
		expect(appEntryName(`https://preview.example/_app/immutable/entry/${entry}`)).toBe(entry);
		expect(appEntryName('https://preview.example/_app/immutable/entry/start.B1.js')).toBeNull();
		expect(appEntryName(`https://preview.example/_app/immutable/chunks/${entry}`)).toBeNull();
	});

	it('records an error status of JavaScript with repeated cookies', () => {
		const edge404 = response(chunk, 404, {
			'content-type': 'text/javascript',
			'cf-ray': 'a637c2715c7f0e0c-TPE',
			'set-cookie': 'a=1\nb=2'
		});
		expect(suspectAppResponse(edge404)).toBe(
			'HTTP 404 /_app/immutable/nodes/33.Btkqf8uo.js content-type=text/javascript cf-ray=a637c2715c7f0e0c-TPE'
		);
	});

	it('records a .js file served without a JavaScript MIME type', () => {
		const record = (headers: Record<string, string>) =>
			suspectAppResponse(response(chunk, 200, headers));
		expect([
			record({ 'content-type': 'text/not-javascript' }),
			record({ 'content-type': 'text/html; charset=utf-8', 'cf-ray': SENTINEL }),
			record({ 'content-type': SENTINEL }),
			record({})
		]).toEqual([
			'HTTP 200 /_app/immutable/nodes/33.Btkqf8uo.js content-type=text/not-javascript cf-ray=-',
			'HTTP 200 /_app/immutable/nodes/33.Btkqf8uo.js content-type=text/html cf-ray=invalid',
			'HTTP 200 /_app/immutable/nodes/33.Btkqf8uo.js content-type=invalid cf-ray=-',
			'HTTP 200 /_app/immutable/nodes/33.Btkqf8uo.js content-type=- cf-ray=-'
		]);
	});

	it('accepts every spelling of a JavaScript MIME type', () => {
		for (const contentType of [
			'text/ecmascript',
			'application/javascript; charset=utf-8',
			' Text/JavaScript ;charset=UTF-8',
			'application/x-javascript'
		])
			expect(suspectAppResponse(response(chunk, 200, { 'content-type': contentType }))).toBeNull();
	});

	it('records a request that got no response', () => {
		const request = { url: () => chunk, failure: () => ({ errorText: 'net::ERR_ABORTED' }) };
		expect(failedAppRequest(request)).toBe(
			'failed net::ERR_ABORTED /_app/immutable/nodes/33.Btkqf8uo.js'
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
		expect(suspectAppResponse(unreadable)).toBeNull();
		expect(
			suspectAppResponse(
				response('https://preview.example/_app/version.json', 200, {
					'content-type': 'application/json'
				})
			)
		).toBeNull();
		const favicon = {
			url: () => 'https://preview.example/favicon.ico',
			failure: () => ({ errorText: 'net::ERR_FAILED' })
		};
		expect(failedAppRequest(favicon)).toBeNull();
	});

	it('ends the record with the app entries requested', () => {
		const failure = 'failed net::ERR_ABORTED /_app/immutable/nodes/33.Btkqf8uo.js';
		expect(formatAppRequests([failure], new Set(['app.Old1.js', 'app.New2.js']), [])).toBe(
			`${failure}\napp entries requested: app.Old1.js app.New2.js`
		);
		expect(formatAppRequests([failure], new Set(), Object.values(BYPASS))).toBe(
			`${failure}\napp entries requested: none`
		);
	});

	it('prints no runner value in the record, raw, with URI escapes or in another ASCII case', () => {
		const nearMiss = 'HTTP 404 /_app/BypassXValue-5f0c.js content-type=- cf-ray=-';
		const record = formatAppRequests(
			[
				'HTTP 404 /_app/Path%20A/B[5f0c].js content-type=- cf-ray=-',
				'HTTP 200 /_app/immutable/chunks/a.js content-type=text/bypass.value-5f0c cf-ray=-',
				'failed net::ERR_ABORTED /_app/%FF%44ec0ded-91c4.js',
				'HTTP 404 /_app/Sigma%CE%A3X.js content-type=- cf-ray=-',
				'HTTP 404 /_app/Half-77e1%41.js content-type=- cf-ray=-',
				'HTTP 404 /_app/Pct%41%22-3b2a.js content-type=- cf-ray=-',
				'HTTP 404 /_app/Tail-3d4e.js content-type=- cf-ray=-',
				nearMiss
			],
			new Set(['app.Alpha.js', 'app.Bravo.js', 'app.Charlie.js']),
			[
				'Path A/B[5f0c]',
				'Bypass.Value-5f0c',
				'Dec0ded-91c4',
				'Sigma\u03a3',
				'Half-77e1%4',
				'Pct%41"-3b2a',
				'Bom-3d4e%EF%BB%BFTail-3d4e',
				'app.Alpha.js app.Bravo.js',
				''
			]
		);
		expect(record.split('\n')).toEqual([
			'HTTP 404 [redacted] content-type=- cf-ray=-',
			'HTTP 200 /_app/immutable/chunks/a.js [redacted] cf-ray=-',
			'failed net::ERR_ABORTED [redacted]',
			'HTTP 404 [redacted] content-type=- cf-ray=-',
			'HTTP 404 [redacted] content-type=- cf-ray=-',
			'HTTP 404 [redacted] content-type=- cf-ray=-',
			'HTTP 404 [redacted] content-type=- cf-ray=-',
			nearMiss,
			'app entries requested: [redacted] [redacted] app.Charlie.js'
		]);
	});
});
