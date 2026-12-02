import type { RequestEvent, RequestHandler } from '@sveltejs/kit';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';

/**
 * Recognises a fetch/undici AbortError, including when it is wrapped as the
 * `cause` of another error (e.g. a `TypeError: fetch failed`).
 */
export function isAbortError(err: unknown): boolean {
	if (!(err instanceof Error)) return false;
	if (err.name === 'AbortError') return true;
	const cause = (err as { cause?: unknown }).cause;
	return cause instanceof Error && cause.name === 'AbortError';
}

/** Rebuild the response so SvelteKit receives mutable headers it can stream. */
function normalizeResponse(response: Response): Response {
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers: new Headers(response.headers)
	});
}

const decodeRedirectBody = Schema.decodeUnknownOption(
	Schema.Struct({ redirect: Schema.Literal(true), url: Schema.String })
);

async function navigationRedirect(request: Request, response: Response): Promise<Response> {
	if (request.headers.get('sec-fetch-mode') !== 'navigate' || response.status !== 200) {
		return response;
	}
	if (!response.headers.get('content-type')?.includes('application/json')) return response;
	const body = decodeRedirectBody(
		await response
			.clone()
			.json()
			.catch(() => null)
	);
	if (Option.isNone(body)) return response;
	const headers = new Headers(response.headers);
	headers.delete('content-type');
	headers.delete('content-length');
	headers.set('location', body.value.url);
	return new Response(null, { status: 302, headers });
}

/** Response headers that name the build which forwarded an auth request. */
export const BUILD_IDENTITY_HEADERS = {
	sourceSha: 'x-preview-source-sha',
	buildUuid: 'x-preview-build-uuid',
	authUpstream: 'x-preview-auth-upstream'
} as const;

const decodeDiscovery = Schema.decodeUnknownOption(
	Schema.Struct({
		sourceSha: Schema.optional(Schema.String),
		buildUuid: Schema.optional(Schema.String)
	})
);

/**
 * The identity headers of a build that serves the E2E discovery document
 * (`/.well-known/e2e-config.json`): its source SHA, its build UUID and the
 * Convex site host it forwards auth requests to. A build without the document,
 * production included, has no preview identity.
 */
export function buildIdentityHeaders(discovery: unknown, convexSiteUrl: string): Headers | null {
	const document = decodeDiscovery(discovery);
	if (Option.isNone(document)) return null;
	const headers = new Headers();
	const { sourceSha, buildUuid } = document.value;
	if (sourceSha) headers.set(BUILD_IDENTITY_HEADERS.sourceSha, sourceSha);
	if (buildUuid) headers.set(BUILD_IDENTITY_HEADERS.buildUuid, buildUuid);
	const upstream = URL.parse(convexSiteUrl)?.host;
	if (upstream) headers.set(BUILD_IDENTITY_HEADERS.authUpstream, upstream);
	return headers;
}

function withIdentity(response: Response, identity: Headers | null): Response {
	identity?.forEach((value, name) => response.headers.set(name, value));
	return response;
}

/**
 * Forwards an auth request through the Better Auth handler. A client abort
 * (page navigation, unload, query cleanup) propagates to the upstream fetch as
 * an AbortError; converting it to a 499 (Client Closed Request) stops it from
 * bubbling up as an unhandled 500 and polluting logs / Sentry. Genuine upstream
 * failures are rethrown, so `handleError` logs and reports them. The concrete
 * path stays out of the log: it can hold a password-reset token. Every
 * response it returns carries the `identity` headers; a build without a
 * preview identity passes `null`.
 */
export async function proxyAuthRequest(
	handler: RequestHandler,
	event: RequestEvent,
	identity: Headers | null
): Promise<Response> {
	try {
		return withIdentity(
			await navigationRedirect(event.request, normalizeResponse(await handler(event))),
			identity
		);
	} catch (err) {
		if (isAbortError(err) || event.request.signal.aborted) {
			return withIdentity(new Response(null, { status: 499 }), identity);
		}
		throw err;
	}
}
