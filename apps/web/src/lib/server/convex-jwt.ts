/**
 * Server-side resolution of the Better Auth Convex JWT for SSR.
 *
 * The `convex_jwt` cookie expires together with the JWT itself (15 minutes by
 * default) while the Better Auth session cookie lives much longer. An idle tab
 * therefore makes authenticated requests without a JWT cookie, and treating
 * those as signed out bounces the user to /signin on full loads and returns
 * viewer-less root layout data on invalidated data requests. When the session
 * cookie is present but the JWT cookie is gone, a fresh JWT is minted from the
 * session via the Better Auth token endpoint instead.
 */

import * as Effect from 'effect/Effect';
import { runRequestEffect, ServerRequest } from './effect-runtime';
import { decodeJwtPayload } from './jwt';

import type { Cookies, RequestEvent } from '@sveltejs/kit';

const JWT_COOKIE_BASE = 'better-auth.convex_jwt';
const SESSION_COOKIE_BASE = 'better-auth.session_token';
// A renewal belongs to a response the browser receives: this one stays on the
// server, and its session cookie can be lost while the row is already renewed.
const TOKEN_ENDPOINT = '/api/auth/convex/token?disableRefresh=true';
const MINT_TIMEOUT_MS = 5000;

/** Better Auth prefixes its cookies with `__Secure-` on HTTPS origins. */
function cookieName(base: string, isSecure: boolean): string {
	return isSecure ? `__Secure-${base}` : base;
}

export function hasBetterAuthSessionCookie(
	event: Pick<RequestEvent, 'request'> & { cookies: Pick<Cookies, 'get'> }
): boolean {
	const isSecure = new URL(event.request.url).protocol === 'https:';
	return !!event.cookies.get(cookieName(SESSION_COOKIE_BASE, isSecure));
}

/**
 * Resolve the Convex JWT for the current request: from the JWT cookie when it
 * is still alive, otherwise re-minted from the Better Auth session. Returns
 * undefined for signed-out requests and when minting fails, which is the same
 * signed-out path the caller took before.
 */
export function resolveConvexToken(
	event: RequestEvent,
	options: { mintFromSession?: boolean } = {}
): Promise<string | undefined> {
	return runRequestEffect(event, convexToken(options));
}

const convexToken = (options: { mintFromSession?: boolean }) =>
	Effect.gen(function* () {
		const event = yield* ServerRequest;
		const isSecure = new URL(event.request.url).protocol === 'https:';
		const jwtCookie = event.cookies.get(cookieName(JWT_COOKIE_BASE, isSecure));
		if (jwtCookie) return jwtCookie;

		if (!hasBetterAuthSessionCookie(event)) return undefined;
		if (options.mintFromSession === false) return undefined;

		// The Better Auth routes run through this hook themselves; minting there
		// would recurse into the token endpoint.
		if (event.url.pathname.startsWith('/api/auth')) return undefined;

		return yield* mintConvexToken(event, isSecure);
	});

/**
 * Tells whether the session behind a token the backend refused has ended, and
 * drops the JWT cookie then. A standing session gets a new JWT cookie. While the
 * token endpoint is unavailable the answer is unknown, and the cookie stays.
 */
export const refusedSessionEnded = Effect.gen(function* () {
	const event = yield* ServerRequest;
	const isSecure = new URL(event.request.url).protocol === 'https:';
	const minted = hasBetterAuthSessionCookie(event)
		? yield* mintFromSession(event, isSecure)
		: 'ended';
	if (minted !== 'ended') return false;
	event.cookies.delete(cookieName(JWT_COOKIE_BASE, isSecure), { path: '/', secure: isSecure });
	return true;
});

type Mint = { token: string } | 'ended' | 'unavailable';

const fetchMintedToken = (event: RequestEvent) =>
	Effect.tryPromise(async (signal): Promise<Mint> => {
		const response = await event.fetch(TOKEN_ENDPOINT, { signal });
		if (!response.ok) {
			await response.body?.cancel();
			return response.status === 401 ? 'ended' : 'unavailable';
		}
		const body = (await response.json()) as { token?: unknown };
		return typeof body.token === 'string' && body.token !== ''
			? { token: body.token }
			: 'unavailable';
	}).pipe(Effect.timeout(MINT_TIMEOUT_MS));

const mintConvexToken = (event: RequestEvent, isSecure: boolean) =>
	Effect.map(mintFromSession(event, isSecure), (minted) =>
		typeof minted === 'string' ? undefined : minted.token
	);

const mintFromSession = (event: RequestEvent, isSecure: boolean) =>
	Effect.gen(function* () {
		const minted = yield* fetchMintedToken(event);
		if (typeof minted === 'string') return minted;
		const { token } = minted;

		// Mirror the cookie Better Auth would set so subsequent requests in the
		// same window skip the extra roundtrip. maxAge derives from the JWT's own
		// exp claim; a token without a readable exp is still returned for this
		// request but not mirrored, since a session-scoped cookie could outlive
		// the JWT and pin an expired token on every following request (the read
		// path prefers an existing cookie and never re-mints while it is set).
		const exp = decodeJwtPayload(token)?.exp;
		if (typeof exp === 'number') {
			event.cookies.set(cookieName(JWT_COOKIE_BASE, isSecure), token, {
				path: '/',
				httpOnly: true,
				sameSite: 'lax',
				secure: isSecure,
				maxAge: Math.max(0, exp - Math.floor(Date.now() / 1000))
			});
		}

		return minted;
	}).pipe(
		// A deploy window or a timeout says nothing about the session.
		Effect.catchCause(() => Effect.succeed<Mint>('unavailable'))
	);
