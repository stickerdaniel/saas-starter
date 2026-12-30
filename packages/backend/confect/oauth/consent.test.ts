// @vitest-environment node
import { createHash, randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { components } from '../../convex/_generated/api';
import {
	HOUR,
	PASSWORD,
	RESOURCE,
	SITE_URL,
	createSession,
	createUser,
	harness,
	rawRows,
	stubAuthEnv,
	type Harness
} from '../account/lifecycle.fixtures';
import { CONSENT_PAGE_PATH } from './resource';

const HOSTED = 'https://app.example.test/callback';
const OTHER_HOST = 'https://other.example.test/callback';
const LOOPBACK = 'http://127.0.0.1:43111/callback';
const KNOWN_APP = 'cursor://anysphere.cursor-mcp/oauth/callback';
const OTHER_APP = 'com.example.app:/callback';

beforeEach(() => {
	stubAuthEnv();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

const verifier = randomBytes(48).toString('base64url');

const post = (body: unknown, headers: Record<string, string> = {}) => ({
	method: 'POST',
	headers: { 'content-type': 'application/json', origin: SITE_URL, ...headers },
	body: JSON.stringify(body)
});

const target = async (response: Response) =>
	new URL(
		response.headers.get('location') ?? ((await response.json()) as { url: string }).url,
		SITE_URL
	);

async function register(t: Harness, redirectUris: string[]) {
	const response = await t.fetch(
		'/api/auth/oauth2/register',
		post({
			client_name: 'Consent client',
			redirect_uris: redirectUris,
			token_endpoint_auth_method: 'none',
			grant_types: ['authorization_code', 'refresh_token'],
			response_types: ['code']
		})
	);
	expect(response.status).toBe(201);
	return ((await response.json()) as { client_id: string }).client_id;
}

const authorizePath = (clientId: string, redirectUri: string, extra: Record<string, string> = {}) =>
	`/api/auth/oauth2/authorize?${new URLSearchParams({
		response_type: 'code',
		client_id: clientId,
		redirect_uri: redirectUri,
		state: 'state',
		scope: 'mcp:read offline_access',
		resource: RESOURCE,
		code_challenge: createHash('sha256').update(verifier).digest('base64url'),
		code_challenge_method: 'S256',
		...extra
	})}`;

async function setup(redirectUris: string[]) {
	const t = harness();
	const user = await createUser(t, { password: PASSWORD });
	const { token } = await createSession(t, user.id);
	const clientId = await register(t, redirectUris);
	const headers = { authorization: `Bearer ${token}` };

	const authorize = async (redirectUri: string, extra?: Record<string, string>) =>
		target(await t.fetch(authorizePath(clientId, redirectUri, extra), { headers }));
	const accept = (page: URL) =>
		t.fetch(
			'/api/auth/oauth2/consent',
			post({ accept: true, oauth_query: page.search.slice(1) }, headers)
		);
	const denyWhileSessionRenews = async (page: URL) => {
		const signedIn = await t.fetch(
			'/api/auth/sign-in/email',
			post({ email: user.email, password: PASSWORD })
		);
		const cookie = signedIn.headers
			.getSetCookie()
			.map((header) => header.split(';')[0])
			.join('; ');
		for (const { _id } of await rawRows(t, 'session', 'userId', user.id)) {
			await t.mutation(components.betterAuth.adapter.updateOne, {
				input: {
					model: 'session',
					where: [{ field: '_id', operator: 'eq', value: _id }],
					update: { expiresAt: Date.now() + HOUR }
				}
			});
		}
		const response = await t.fetch(
			'/api/auth/oauth2/consent',
			post({ accept: false, oauth_query: page.search.slice(1) }, { cookie })
		);
		expect(response.headers.getSetCookie()).not.toEqual([]);
		return target(response);
	};
	const signIn = async (page: URL) =>
		target(
			await t.fetch(
				'/api/auth/sign-in/email',
				post({ email: user.email, password: PASSWORD, oauth_query: page.search.slice(1) })
			)
		);
	const requestToken = async (body: Record<string, string>) => {
		const response = await t.fetch('/api/auth/oauth2/token', {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ client_id: clientId, resource: RESOURCE, ...body }).toString()
		});
		return {
			status: response.status,
			body: (await response.json()) as { refresh_token: string }
		};
	};
	const exchange = (code: string, redirectUri: string) =>
		requestToken({
			grant_type: 'authorization_code',
			code,
			redirect_uri: redirectUri,
			code_verifier: verifier
		});
	const refresh = (refreshToken: string) =>
		requestToken({ grant_type: 'refresh_token', refresh_token: refreshToken });
	const allow = async (redirectUri: string) => {
		const callback = await target(await accept(await authorize(redirectUri)));
		return callback.searchParams.get('code') ?? '';
	};

	return {
		t,
		user,
		clientId,
		authorize,
		accept,
		denyWhileSessionRenews,
		signIn,
		exchange,
		refresh,
		allow
	};
}

const consentPageFor = (redirectUri: string) => ({ page: CONSENT_PAGE_PATH, redirectUri });

const shown = (url: URL) => ({
	page: url.pathname,
	redirectUri: url.searchParams.get('redirect_uri')
});

const answer = (url: URL) => ({
	to: `${url.origin}${url.pathname}`,
	code: url.searchParams.has('code'),
	error: url.searchParams.get('error'),
	state: url.searchParams.get('state')
});

const codeTo = (to: string) => ({ to, code: true, error: null, state: 'state' });
const consentRequiredTo = (to: string) => ({
	to,
	code: false,
	error: 'consent_required',
	state: 'state'
});

describe('the consent page', () => {
	it.each([
		['another host', HOSTED, OTHER_HOST],
		['a host after an app on this device', LOOPBACK, OTHER_HOST],
		['an app on this device after a host', HOSTED, LOOPBACK],
		['another app on this device', KNOWN_APP, OTHER_APP],
		['an app with its own scheme after a loopback address', LOOPBACK, KNOWN_APP]
	])('appears for %s', async (_, first, second) => {
		const { authorize, allow } = await setup([first, second]);
		await allow(first);

		expect(shown(await authorize(second))).toEqual(consentPageFor(second));
	});

	it('is required for each destination with prompt=none', async () => {
		const { authorize, allow } = await setup([HOSTED, OTHER_HOST]);
		await allow(HOSTED);

		expect(answer(await authorize(OTHER_HOST, { prompt: 'none' }))).toEqual(
			consentRequiredTo(OTHER_HOST)
		);
	});

	it('appears for each destination after a sign-in', async () => {
		const { t, clientId, allow, signIn } = await setup([HOSTED, OTHER_HOST]);
		await allow(HOSTED);

		const signInPage = await target(await t.fetch(authorizePath(clientId, OTHER_HOST)));
		expect(signInPage.pathname).toBe('/signin');
		expect(shown(await signIn(signInPage))).toEqual(consentPageFor(OTHER_HOST));
	});

	it('appears after a sign-in that an answered request asked for', async () => {
		const { authorize, accept, allow, signIn } = await setup([HOSTED, OTHER_HOST]);
		await allow(HOSTED);

		const signInPage = await authorize(OTHER_HOST, { max_age: '0' });
		const signInAgain = await target(await accept(signInPage));
		expect(signInAgain.pathname).toBe('/signin');
		expect(shown(await signIn(signInAgain))).toEqual(consentPageFor(OTHER_HOST));
	});

	it('issues no code for a destination the person denied', async () => {
		const { authorize, allow, denyWhileSessionRenews } = await setup([HOSTED, OTHER_HOST]);
		await allow(HOSTED);

		const denied = await denyWhileSessionRenews(await authorize(OTHER_HOST));
		expect(denied.searchParams.has('code')).toBe(false);
	});

	it('leads to tokens for each allowed destination and keeps the earlier refresh token', async () => {
		const { t, user, allow, exchange, refresh } = await setup([HOSTED, OTHER_HOST]);
		const first = await exchange(await allow(HOSTED), HOSTED);
		const second = await exchange(await allow(OTHER_HOST), OTHER_HOST);

		expect([first.status, second.status]).toEqual([200, 200]);
		expect((await refresh(first.body.refresh_token)).status).toBe(200);
		expect((await refresh(second.body.refresh_token)).status).toBe(200);
		expect(await rawRows(t, 'oauthConsent', 'userId', user.id)).toHaveLength(1);
	});

	it.each([
		['one address', [HOSTED], HOSTED],
		['two addresses on one host', [HOSTED, 'https://app.example.test/second'], HOSTED],
		['a new loopback port', [LOOPBACK], 'http://127.0.0.1:50222/callback'],
		[
			'the other loopback host',
			[LOOPBACK, 'http://localhost/callback'],
			'http://localhost:50222/callback'
		]
	])('stays away after the first time for %s', async (_, registered, next) => {
		const { authorize, allow } = await setup(registered);
		await allow(registered[0]!);
		const to = `${new URL(next).origin}${new URL(next).pathname}`;

		expect(answer(await authorize(next))).toEqual(codeTo(to));
		expect(answer(await authorize(next, { prompt: 'none' }))).toEqual(codeTo(to));
	});

	it.each([
		['a known app', [KNOWN_APP]],
		['two addresses of a known app', [KNOWN_APP, 'cursor://anysphere.cursor-mcp/second']],
		['an app with a reverse-domain scheme', [OTHER_APP]]
	])('stays away after the first time for %s', async (_, registered) => {
		const { authorize, allow } = await setup(registered);
		await allow(registered[0]!);

		const next = await authorize(registered.at(-1)!, { prompt: 'none' });
		expect(next.href.split('?')[0]).toBe(registered.at(-1));
		expect(next.searchParams.has('code')).toBe(true);
	});

	it('grants nothing to an address with an unlisted app scheme', async () => {
		const redirectUri = 'unlisted://app.example.test/callback';
		const { t, user, authorize, accept } = await setup([redirectUri]);

		expect((await accept(await authorize(redirectUri))).status).toBe(400);
		expect(await rawRows(t, 'oauthConsent', 'userId', user.id)).toEqual([]);
	});
});
