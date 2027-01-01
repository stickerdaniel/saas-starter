import type { RequestEvent } from '@sveltejs/kit';
import { betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { authPageURL } from '#lib/utils/url.js';
import {
	authPageRedirect,
	handle,
	httpsRedirect,
	resolveBarePathLanguage,
	shouldBypassLanguageRedirect,
	shouldRenderPublicMarkdownNotFound,
	verificationFailureRedirect
} from './hooks.server';

const runtime = vi.hoisted(() => ({ dev: true }));

vi.mock('$app/env', async (importOriginal) => ({
	...(await importOriginal<object>()),
	get dev() {
		return runtime.dev;
	}
}));

const convexRoles = vi.hoisted(() => new Map<string | undefined, string>());
vi.mock('#lib/server/convex-http.js', () => ({
	createServerConvexHttpClient: ({ token }: { token?: string }) => ({
		query: async () => {
			const role = convexRoles.get(token);
			if (!role) throw new Error('Could not verify the token');
			return { role };
		}
	})
}));

async function runHandle(pathname: string, headers: Record<string, string>) {
	const url = new URL(`https://example.com${pathname}`);
	const event = {
		url,
		request: new Request(url, { headers }),
		route: { id: '/[[lang]]/[...path]' },
		params: { lang: 'en' },
		locals: {},
		cookies: { get: () => undefined, getAll: () => [] }
	} as unknown as RequestEvent;
	const resolve = vi.fn(async () => new Response('page', { status: 404 }));
	const { with_request_store } = await vi.importActual<{
		with_request_store: <T>(store: { event: RequestEvent; state: object }, run: () => T) => T;
	}>('@sveltejs/kit/internal/server');
	const response = await with_request_store({ event, state: {} }, () => handle({ event, resolve }));
	return { response, resolve };
}

describe('hooks.server', () => {
	// Negotiated Markdown returns before resolve(), so only a handle outside it adds headers.
	it('sends security headers on an early Markdown response', async () => {
		const url = new URL('https://example.com/en/pricing');
		const event = {
			url,
			request: new Request(url, { headers: { Accept: 'text/markdown' } }),
			route: { id: '/[[lang]]/(marketing)/pricing' },
			params: { lang: 'en' },
			locals: {},
			cookies: { get: () => undefined, getAll: () => [] }
		} as unknown as RequestEvent;
		const resolve = vi.fn();
		// Kit's server runtime opens this store around every handle call; sequence() reads it.
		// The module ships no public types, so its one used export is typed here.
		const { with_request_store } = await vi.importActual<{
			with_request_store: <T>(store: { event: RequestEvent; state: object }, run: () => T) => T;
		}>('@sveltejs/kit/internal/server');

		const response = await with_request_store({ event, state: {} }, () =>
			handle({ event, resolve })
		);

		expect(resolve).not.toHaveBeenCalled();
		expect(response.headers.get('Content-Type')).toContain('text/markdown');
		expect(response.headers.get('X-Frame-Options')).toBe('DENY');
		expect(response.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
	});

	it('answers a Markdown address with the negotiated page body and its canonical page', async () => {
		const page = await runHandle('/en/pricing', { Accept: 'text/markdown' });
		const alias = await runHandle('/en/pricing.md', {});

		expect(alias.resolve).not.toHaveBeenCalled();
		expect(alias.response.headers.get('Content-Type')).toContain('text/markdown');
		const body = await alias.response.text();
		const canonical = body.match(/^canonical: "(.+)"$/m)![1];
		expect(new URL(canonical!).pathname).toBe('/en/pricing');
		expect(alias.response.headers.get('Link')).toBe(`<${canonical}>; rel="canonical"`);
		expect(body).toBe(await page.response.text());
	});

	it('bypasses localization redirects for root files and api routes', () => {
		expect(shouldBypassLanguageRedirect('/llms.txt')).toBe(true);
		expect(shouldBypassLanguageRedirect('/llms.txt/')).toBe(true);
		expect(shouldBypassLanguageRedirect('/robots.txt')).toBe(true);
		expect(shouldBypassLanguageRedirect('/robots.txt/')).toBe(true);
		expect(shouldBypassLanguageRedirect('/sitemap.xml')).toBe(true);
		expect(shouldBypassLanguageRedirect('/sitemap.xml/')).toBe(true);
		expect(shouldBypassLanguageRedirect('/og-video.mp4')).toBe(true);
		expect(shouldBypassLanguageRedirect('/api/auth/session')).toBe(true);
		expect(shouldBypassLanguageRedirect('/mcp')).toBe(true);
		expect(shouldBypassLanguageRedirect('/en/pricing')).toBe(false);
	});
});

const jwt = (payload: Record<string, unknown>) =>
	['{"alg":"RS256"}', JSON.stringify(payload)]
		.map((part) => Buffer.from(part).toString('base64url'))
		.concat('signature')
		.join('.');
const sessionCookies = (token: string) => ({
	'__Secure-better-auth.session_token': 'session-token.signature',
	'__Secure-better-auth.convex_jwt': token
});

async function request(path: string, routeId: string, cookies: Record<string, string>) {
	const url = new URL(`https://example.com${path}`);
	const event = {
		url,
		request: new Request(url),
		route: { id: routeId },
		params: { lang: 'en' },
		locals: {},
		cookies: { get: (name: string) => cookies[name], getAll: () => [], set: vi.fn() },
		fetch: vi.fn()
	} as unknown as RequestEvent;
	const resolve = vi.fn(
		async () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } })
	);
	const { with_request_store } = await vi.importActual<{
		with_request_store: <T>(store: { event: RequestEvent; state: object }, run: () => T) => T;
	}>('@sveltejs/kit/internal/server');
	const outcome = await with_request_store({ event, state: {} }, async () =>
		handle({ event, resolve })
	).then(
		(response) => ({ response, location: undefined }),
		(error: { location?: string }) => ({ response: undefined, location: error.location })
	);
	return { ...outcome, locals: event.locals, fetch: event.fetch };
}

describe('a visitor session', () => {
	const VISITOR_JWT = jwt({ sub: 'visitor-1', isAnonymous: true });
	const ACCOUNT_JWT = jwt({ sub: 'account-1', isAnonymous: false });

	it('is sent from the app to sign-in', async () => {
		const { location } = await request('/en/app', '/[[lang]]/app', sessionCookies(VISITOR_JWT));
		expect(location).toBe('/en/signin?redirectTo=%2Fen%2Fapp');
	});

	it('stays on sign-in, where an account is sent on to the app', async () => {
		const visitor = await request(
			'/en/signin',
			'/[[lang]]/(auth)/signin',
			sessionCookies(VISITOR_JWT)
		);
		const account = await request(
			'/en/signin',
			'/[[lang]]/(auth)/signin',
			sessionCookies(ACCOUNT_JWT)
		);
		expect(visitor.response?.status).toBe(200);
		expect(account.location).toBe('/en/app');
	});

	it('serves the build identity without minting a token from the session', async () => {
		const { response, fetch } = await request(
			'/.well-known/e2e-config.json',
			'/.well-known/e2e-config.json',
			{ '__Secure-better-auth.session_token': 'session-token.signature' }
		);
		expect(response?.status).toBe(200);
		expect(fetch).not.toHaveBeenCalled();
	});

	it('loads pricing without an account token and keeps the page private', async () => {
		const { response, locals } = await request(
			'/en/pricing',
			'/[[lang]]/(marketing)/pricing',
			sessionCookies(VISITOR_JWT)
		);
		expect(locals).toMatchObject({ token: undefined, visitorToken: VISITOR_JWT });
		expect(response?.headers.get('cache-control')).toBe('private, no-cache');
	});
});

describe('admin pages', () => {
	const TOKEN = jwt({ sub: 'user-1', role: 'admin' });
	const paths = ['/en/admin/licenses', '/en/%61dmin/licenses', '/api/admin/licenses'];

	afterEach(() => {
		convexRoles.clear();
		vi.restoreAllMocks();
	});

	const visit = async (path: string, cookies: Record<string, string>) => {
		const { response, location } = await request(path, '/[[lang]]/admin/licenses', cookies);
		return { status: response?.status, location };
	};

	it.each(paths)('open %s for an admin', async (path) => {
		convexRoles.set(TOKEN, 'admin');
		expect(await visit(path, sessionCookies(TOKEN))).toEqual({ status: 200, location: undefined });
	});

	it.each(paths)('keep %s closed for an account without the role', async (path) => {
		convexRoles.set(TOKEN, 'user');
		expect(await visit(path, sessionCookies(TOKEN))).toEqual({
			status: undefined,
			location: '/en/app'
		});
	});

	it.each(paths)('keep %s closed without an answer from Convex', async (path) => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		expect(await visit(path, sessionCookies(TOKEN))).toEqual({
			status: undefined,
			location: '/en/app'
		});
	});

	it.each(paths)('send a signed-out request for %s to sign-in', async (path) => {
		expect(await visit(path, {})).toEqual({
			status: undefined,
			location: `/en/signin?redirectTo=${encodeURIComponent(path)}`
		});
	});
});

describe('a plain-http request', () => {
	async function handleHttp() {
		const url = new URL('http://saas.example.com/en/pricing?plan=pro');
		const event = {
			url,
			request: new Request(url),
			route: { id: '/[[lang]]/(marketing)/pricing' },
			params: { lang: 'en' },
			locals: {},
			cookies: { get: () => undefined, getAll: () => [] }
		} as unknown as RequestEvent;
		const resolve = vi.fn(async () => new Response('page'));
		const { with_request_store } = await vi.importActual<{
			with_request_store: <T>(store: { event: RequestEvent; state: object }, run: () => T) => T;
		}>('@sveltejs/kit/internal/server');

		const response = await with_request_store({ event, state: {} }, () =>
			handle({ event, resolve })
		);
		return { response, resolve };
	}

	it('moves to https with its path and query kept in production', async () => {
		runtime.dev = false;
		const { response, resolve } = await handleHttp().finally(() => (runtime.dev = true));

		expect(resolve).not.toHaveBeenCalled();
		expect(response.status).toBe(308);
		expect(response.headers.get('Location')).toBe('https://saas.example.com/en/pricing?plan=pro');
		expect(response.headers.get('Strict-Transport-Security')).toContain('max-age=');
	});

	it('stays on http in dev', async () => {
		const { resolve } = await handleHttp();
		expect(resolve).toHaveBeenCalled();
	});

	it('leaves an https request and a loopback host alone', () => {
		expect(httpsRedirect(new URL('https://saas.example.com/en'))).toBeNull();
		for (const host of ['localhost:4173', '127.0.0.1:3000', '[::1]:3000', 'app.localhost']) {
			expect(httpsRedirect(new URL(`http://${host}/en`)), host).toBeNull();
		}
	});
});

describe('shouldRenderPublicMarkdownNotFound', () => {
	const input = {
		method: 'GET',
		request: new Request('https://example.com/en/missing', {
			headers: { Accept: 'text/markdown' }
		}),
		status: 404,
		routeId: '/[[lang]]/[...path]',
		pathname: '/en/missing',
		lang: 'en'
	};

	it('matches only a localized public catch-all markdown 404', () => {
		expect(shouldRenderPublicMarkdownNotFound(input)).toBe(true);
		expect(shouldRenderPublicMarkdownNotFound({ ...input, method: 'HEAD' })).toBe(true);
	});

	it.each([
		{
			request: new Request('https://example.com/en/missing', { headers: { Accept: 'text/html' } })
		},
		{
			request: new Request('https://example.com/en/missing', {
				headers: { Accept: 'text/markdown;q=0' }
			})
		},
		{ method: 'POST' },
		{ status: 500 },
		{ routeId: '/[[lang]]/(marketing)/privacy' },
		{ pathname: '/en/app/missing' },
		{ pathname: '/en/admin/missing' },
		{ lang: 'it' }
	])('rejects a non-public or non-markdown case', (override) => {
		expect(shouldRenderPublicMarkdownNotFound({ ...input, ...override })).toBe(false);
	});
});

describe('resolveBarePathLanguage', () => {
	it('prefers a valid lang_pref cookie over Accept-Language', () => {
		expect(resolveBarePathLanguage('de', 'en-US,en;q=0.9')).toBe('de');
	});
	it('ignores an unsupported/tampered cookie and falls back to Accept-Language', () => {
		expect(resolveBarePathLanguage('xx', 'fr-FR,fr;q=0.9')).toBe('fr');
		expect(resolveBarePathLanguage('../../etc', 'es;q=0.8')).toBe('es');
	});
	it('uses the first supported Accept-Language tag when no cookie', () => {
		expect(resolveBarePathLanguage(undefined, 'de-DE,de;q=0.9,en;q=0.8')).toBe('de');
		expect(resolveBarePathLanguage(undefined, 'pt-BR,pt;q=0.9,es;q=0.8')).toBe('es');
	});
	it('defaults to en when neither cookie nor header yields a supported language', () => {
		expect(resolveBarePathLanguage(undefined, null)).toBe('en');
		expect(resolveBarePathLanguage(undefined, 'pt-BR,ja;q=0.8')).toBe('en');
	});
});

describe('verificationFailureRedirect', () => {
	// The four codes `redirectOnError` appends
	// (better-auth/dist/api/routes/email-verification.mjs). They arrive on
	// whatever page the link was minted with, which is why this sits in the
	// hook and not on a page.
	it.each(['TOKEN_EXPIRED', 'INVALID_TOKEN', 'USER_NOT_FOUND', 'INVALID_USER'])(
		'sends %s to sign-in with the destination intact',
		(code) => {
			expect(verificationFailureRedirect('/en/app/settings', `?error=${code}`, 'en')).toBe(
				`/en/signin?redirectTo=%2Fen%2Fapp%2Fsettings&error=${code}`
			);
		}
	);

	it('rescues a public destination, which no page would have reported', () => {
		// What the pricing table writes for a signed-out visitor clicking
		// checkout. Nothing on that page reads `error`, so before this the user
		// was told nothing at all.
		expect(
			verificationFailureRedirect('/en/pricing', '?checkout=pro&error=TOKEN_EXPIRED', 'en')
		).toBe('/en/signin?redirectTo=%2Fen%2Fpricing%3Fcheckout%3Dpro&error=TOKEN_EXPIRED');
	});

	it('leaves a failed address change to its own page', () => {
		expect(
			verificationFailureRedirect('/de/email-change', '?changed=true&error=TOKEN_EXPIRED', 'de')
		).toBeNull();
	});

	it('unwraps the interstitial rather than carrying it forward', () => {
		// A signed-in visitor opening someone else's expired link bounces off
		// sign-in straight back to `redirectTo`. Carrying the interstitial there
		// put them on a page announcing a verification that had just failed.
		expect(
			verificationFailureRedirect(
				'/en/email-verified',
				'?redirectTo=%2Fen%2Fapp&error=TOKEN_EXPIRED',
				'en'
			)
		).toBe('/en/signin?redirectTo=%2Fen%2Fapp&error=TOKEN_EXPIRED');
	});

	it('falls back when the interstitial carries nothing usable', () => {
		expect(verificationFailureRedirect('/de/email-verified', '?error=INVALID_TOKEN', 'de')).toBe(
			'/de/signin?redirectTo=%2Fde%2Fapp&error=INVALID_TOKEN'
		);
		expect(
			verificationFailureRedirect(
				'/en/email-verified',
				'?redirectTo=%2F%2Fevil.com&error=INVALID_TOKEN',
				'en'
			)
		).toBe('/en/signin?redirectTo=%2Fen%2Fapp&error=INVALID_TOKEN');
	});

	it('unwraps an interstitial wrapping another one', () => {
		// Sign-up accepts any same-origin continuation, another interstitial
		// included, so one layer is not the limit and stopping there lands the
		// bounce on a page announcing the verification that just failed.
		expect(
			verificationFailureRedirect(
				'/en/email-verified',
				'?redirectTo=%2Fen%2Femail-verified%3FredirectTo%3D%252Fen%252Fapp%2Fsettings&error=INVALID_TOKEN',
				'en'
			)
		).toBe('/en/signin?redirectTo=%2Fen%2Fapp%2Fsettings&error=INVALID_TOKEN');
	});

	it('gives up on a chain deeper than any real link', () => {
		const nested = (depth: number): string =>
			depth === 0
				? '/en/app/settings'
				: `/en/email-verified?redirectTo=${encodeURIComponent(nested(depth - 1))}`;

		expect(
			verificationFailureRedirect(
				'/en/email-verified',
				`?redirectTo=${encodeURIComponent(nested(6))}&error=TOKEN_EXPIRED`,
				'en'
			)
		).toBe('/en/signin?redirectTo=%2Fen%2Fapp&error=TOKEN_EXPIRED');
	});

	it('leaves sign-in alone, which reads the code itself', () => {
		expect(verificationFailureRedirect('/en/signin', '?error=TOKEN_EXPIRED', 'en')).toBeNull();
	});

	it("ignores an application's own error parameter", () => {
		expect(verificationFailureRedirect('/en/app', '?error=checkout_failed', 'en')).toBeNull();
		expect(verificationFailureRedirect('/en/app', '', 'en')).toBeNull();
	});

	it('keeps the language of the page the link landed on', () => {
		expect(verificationFailureRedirect('/de/app', '?error=INVALID_TOKEN', 'de')).toBe(
			'/de/signin?redirectTo=%2Fde%2Fapp&error=INVALID_TOKEN'
		);
	});

	/**
	 * A reset page carrying a rejected token is another waiting room. Better Auth
	 * appends `INVALID_TOKEN` to the callback instead of providing a token, so
	 * leaving it in the chain would end the journey on a form without a token.
	 */
	it('unwraps a rejected reset page rather than ending on it', () => {
		expect(
			verificationFailureRedirect(
				'/de/reset-password',
				'?redirectTo=%2Fde%2Fapp%2Fsettings%3Ftab%3Dprofile%23section&error=INVALID_TOKEN',
				'de'
			)
		).toBe(
			'/de/signin?redirectTo=%2Fde%2Fapp%2Fsettings%3Ftab%3Dprofile%23section&error=INVALID_TOKEN&link=reset'
		);
	});

	it('falls back when the rejected reset page carries nothing usable', () => {
		expect(verificationFailureRedirect('/en/reset-password', '?error=INVALID_TOKEN', 'en')).toBe(
			'/en/signin?redirectTo=%2Fen%2Fapp&error=INVALID_TOKEN&link=reset'
		);
		expect(
			verificationFailureRedirect(
				'/en/reset-password',
				'?redirectTo=%2F%2Fevil.com&error=INVALID_TOKEN',
				'en'
			)
		).toBe('/en/signin?redirectTo=%2Fen%2Fapp&error=INVALID_TOKEN&link=reset');
		expect(
			verificationFailureRedirect(
				'/en/reset-password',
				'?redirectTo=%2Fpricing&error=INVALID_TOKEN',
				'en'
			)
		).toBe('/en/signin?redirectTo=%2Fen%2Fapp&error=INVALID_TOKEN&link=reset');
	});

	/**
	 * Read only `redirectTo` from each layer. An adjacent token would otherwise
	 * remain in the link, address bar, and referrer of every following page.
	 */
	it('leaves the token behind instead of carrying it into the destination', () => {
		const redirect = verificationFailureRedirect(
			'/de/reset-password',
			'?redirectTo=%2Fde%2Fapp%2Fsettings&token=a-live-reset-token&error=INVALID_TOKEN',
			'de'
		);

		expect(redirect).toBe(
			'/de/signin?redirectTo=%2Fde%2Fapp%2Fsettings&error=INVALID_TOKEN&link=reset'
		);
		expect(redirect).not.toContain('a-live-reset-token');
	});

	it('terminates on a chain that mixes both waiting rooms', () => {
		const nested = (depth: number): string =>
			depth === 0
				? '/en/app/settings'
				: `/en/${depth % 2 === 0 ? 'email-verified' : 'reset-password'}?redirectTo=${encodeURIComponent(nested(depth - 1))}`;

		expect(
			verificationFailureRedirect(
				'/en/reset-password',
				`?redirectTo=${encodeURIComponent(nested(2))}&error=INVALID_TOKEN`,
				'en'
			)
		).toBe('/en/signin?redirectTo=%2Fen%2Fapp%2Fsettings&error=INVALID_TOKEN&link=reset');

		expect(
			verificationFailureRedirect(
				'/en/reset-password',
				`?redirectTo=${encodeURIComponent(nested(6))}&error=INVALID_TOKEN`,
				'en'
			)
		).toBe('/en/signin?redirectTo=%2Fen%2Fapp&error=INVALID_TOKEN&link=reset');
	});

	// A reset page with a token is not a failure. The form renders and consumes it.
	it('leaves a reset page that actually got a token alone', () => {
		expect(
			verificationFailureRedirect(
				'/de/reset-password',
				'?redirectTo=%2Fde%2Fapp%2Fsettings&token=a-live-reset-token',
				'de'
			)
		).toBeNull();
	});
});

/**
 * These are the two URLs the installed Better Auth version actually produces.
 *
 * The handler supplies a real reset link and a real rejection, and both enter
 * the hook unchanged. A hand-built pair would only repeat the assumption that
 * caused the defect.
 */
describe('verificationFailureRedirect against a real Better Auth redirect', () => {
	const BASE = 'https://example.test';
	const EMAIL = 'hook-recovery@example.test';
	const DESTINATION = '/de/app/settings?tab=profile#section';

	let sentURL = '';

	const auth = betterAuth({
		baseURL: BASE,
		secret: 'test-secret-that-is-long-enough-for-signing',
		database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
		emailAndPassword: {
			enabled: true,
			sendResetPassword: async ({ url }) => {
				sentURL = url;
			}
		},
		advanced: { disableOriginCheck: false }
	});

	beforeAll(async () => {
		const signUp = await auth.handler(
			new Request(`${BASE}/api/auth/sign-up/email`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', origin: BASE },
				body: JSON.stringify({
					email: EMAIL,
					password: 'correct-horse-battery-staple',
					name: 'Hook Recovery'
				})
			})
		);
		expect(signUp.status, await signUp.text()).toBe(200);

		const requested = await auth.handler(
			new Request(`${BASE}/api/auth/request-password-reset`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', origin: BASE },
				body: JSON.stringify({
					email: EMAIL,
					redirectTo: authPageURL('/de/reset-password', DESTINATION)
				})
			})
		);
		expect(requested.status, await requested.text()).toBe(200);
	});

	/** Return the browser destination the handler produces for this link. */
	async function landing(url: string | URL): Promise<URL> {
		const response = await auth.handler(new Request(url));
		expect(response.status).toBe(302);
		return new URL(response.headers.get('location')!);
	}

	it('rescues the destination out of a rejection it really produced', async () => {
		const rejected = new URL(sentURL);
		rejected.pathname = rejected.pathname.replace(/[^/]+$/, 'not-a-real-token');
		const landed = await landing(rejected);

		expect(verificationFailureRedirect(landed.pathname, landed.search, 'de')).toBe(
			`/de/signin?redirectTo=${encodeURIComponent(DESTINATION)}&error=INVALID_TOKEN&link=reset`
		);
	});

	it('stays out of the way of the link that worked', async () => {
		const landed = await landing(sentURL);

		expect(landed.searchParams.get('token')).toBeTruthy();
		expect(verificationFailureRedirect(landed.pathname, landed.search, 'de')).toBeNull();
	});
});

describe('authPageRedirect', () => {
	it('sends a signed-in visitor to the destination they arrived with', () => {
		expect(authPageRedirect('?redirectTo=%2Fen%2Fapp%2Fsettings', 'en')).toBe('/en/app/settings');
	});

	it('falls back to the localized app when nothing usable came with them', () => {
		expect(authPageRedirect('', 'de')).toBe('/de/app');
		expect(authPageRedirect('?redirectTo=https%3A%2F%2Fevil.example', 'de')).toBe('/de/app');
	});

	/**
	 * The case round 13 found. An expired verification mail opened in a browser
	 * that already holds a session lands on sign-in through
	 * verificationFailureRedirect, and bouncing it onward would drop the only
	 * report of the failure that exists. The link cannot be retried into a
	 * better outcome, so the message is all the user can be given.
	 */
	it('leaves a signed-in visitor on the page that reports a failed link', () => {
		for (const code of ['TOKEN_EXPIRED', 'INVALID_TOKEN', 'USER_NOT_FOUND', 'INVALID_USER']) {
			expect(authPageRedirect(`?redirectTo=%2Fen%2Fapp&error=${code}`, 'en')).toBeNull();
		}
	});

	/**
	 * Better Auth appends its code after whatever the callback URL already
	 * carried, so a destination with an `error` of its own pushes the one that
	 * matters into second place. Reading only the first value bounced the visitor
	 * past the report.
	 */
	it('finds the code behind an error the destination brought itself', () => {
		expect(
			authPageRedirect('?redirectTo=%2Fen%2Fapp&error=checkout_failed&error=TOKEN_EXPIRED', 'en')
		).toBeNull();
	});

	it('still sends them on for an error the page reports without a link behind it', () => {
		expect(authPageRedirect('?redirectTo=%2Fen%2Fapp&error=account_not_linked', 'en')).toBe(
			'/en/app'
		);
	});

	/**
	 * A destination that is not a page of this application. Cloudflare answers a
	 * root asset from the asset store before the Worker runs, so a failure
	 * appended to one arrives as the file itself.
	 */
	it('refuses a destination outside the localized routes', () => {
		expect(authPageRedirect('?redirectTo=%2Ffavicon.ico', 'en')).toBe('/en/app');
		expect(authPageRedirect('?redirectTo=%2Frobots.txt', 'en')).toBe('/en/app');
	});
});
