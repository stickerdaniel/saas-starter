import { sequence, type Handle, type HandleServerError } from '@sveltejs/kit/hooks';
import { redirect } from '@sveltejs/kit';
import { building, dev } from '$app/env';
import { PUBLIC_SENTRY_DSN } from '$app/env/public';
import {
	isSupportedLanguage,
	DEFAULT_LANGUAGE,
	LANGUAGE_COOKIE_NAME
} from '@repo/product-config/src/i18n/languages.ts';
import {
	matchPublicMarketingMarkdownAlias,
	matchPublicMarketingRoute
} from '#lib/marketing/public-routes.js';
import {
	createMarketingMarkdownResponse,
	createPublicMarkdownNotFoundResponse,
	getMarketingMarkdownDocument,
	isMarkdownRequest
} from '#lib/markdown/marketing.js';
import { docsMarkdownResponse } from '#lib/docs/markdown.server.js';
import { DOCS_PAGE_ROUTE_ID, matchDocsPagePath } from '#lib/docs/urls.js';
import { devNotice } from '@repo/backend/shared/dev/notice.ts';
import { resolveSiteOrigin } from '#lib/config/site-origin.js';
import { applyCacheControl } from '#lib/server/cache-control.js';
import { handleFontPreload } from '#lib/server/font-preload.js';
import { decodeJwtPayload } from '#lib/server/jwt.js';
import { isVisitor } from '@repo/backend/confect/utils/visitor.ts';
import { resolveConvexToken } from '#lib/server/convex-jwt.js';
import { createServerConvexHttpClient } from '#lib/server/convex-http.js';
import { reportRecoveredFailure } from '#lib/server/recovered-failure.js';
import { api } from '@repo/backend/convex/_generated/api.js';
import {
	isAdminRoute,
	isProtectedRoute,
	shouldUsePublicAuthSnapshot
} from '#lib/server/auth-route.js';
import { loadSentry, loadSentryHandle } from '#lib/monitoring/sentry.js';
import { logFailureRecord } from '#lib/server/failure-record.js';
import {
	FAILED_LINK_PARAM,
	FAILED_RESET_LINK,
	safeAuthDestination,
	splitDestinationError,
	verificationErrorIn
} from '#lib/utils/url.js';
import { SIDEBAR_COOKIE_NAME } from '@repo/ui/src/components/ui/sidebar/constants.ts';
import { THREAD_LIST_COOKIE_NAME } from '#lib/components/authenticated/thread-list-state.js';

if (!PUBLIC_SENTRY_DSN) {
	devNotice({
		feature: 'Error monitoring (Sentry)',
		missing: ['PUBLIC_SENTRY_DSN'],
		scope: 'vite-public'
	});
}

function isAuthPage(pathname: string): boolean {
	return /^\/[a-z]{2}\/(signin|signup)$/.test(pathname);
}

function isShadcnDemoRoute(pathname: string): boolean {
	return /^\/[a-z]{2}\/shadcn-demo(\/|$)/.test(pathname);
}

/** `event.url.search` throws during prerendering. */
function safeUrlSearch(url: URL): string {
	try {
		return url.search;
	} catch {
		return '';
	}
}

export function shouldBypassLanguageRedirect(pathname: string): boolean {
	if (pathname.startsWith('/api') || pathname.startsWith('/.well-known/')) {
		return true;
	}

	const normalizedPath = pathname !== '/' ? pathname.replace(/\/+$/, '') : pathname;
	return ['/llms.txt', '/mcp', '/robots.txt', '/sitemap.xml', '/og-video.mp4'].includes(
		normalizedPath
	);
}

/**
 * Language of a prefixless path, by precedence: a supported lang_pref cookie
 * choice, the first supported Accept-Language tag, then DEFAULT_LANGUAGE. The
 * cookie value is untrusted, so it is validated. Exported for the unit guard.
 */
export function resolveBarePathLanguage(
	cookieValue: string | undefined,
	acceptLanguage: string | null
): string {
	if (isSupportedLanguage(cookieValue)) {
		return cookieValue;
	}
	if (acceptLanguage) {
		const tags = acceptLanguage.split(',').map((lang) => lang.split(';')[0]!.trim().split('-')[0]!);
		const supported = tags.find((lang) => isSupportedLanguage(lang));
		if (supported) return supported;
	}
	return DEFAULT_LANGUAGE;
}

const LOOPBACK_HOST = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])$|\.localhost$/;

/**
 * The https address of a plain-http request, or null. A browser that loads the
 * app over http has no secure context, so `crypto.randomUUID` is undefined in
 * the client. The adapter sets the scheme of `event.url`: Workers pass the
 * visitor's, and adapter-node takes it from `ORIGIN` or `PROTOCOL_HEADER`, so a
 * Node proxy that terminates TLS owns its own http redirect. Loopback hosts
 * stay on http so a local production build still serves.
 */
export function httpsRedirect(url: URL): string | null {
	if (url.protocol !== 'http:' || LOOPBACK_HOST.test(url.hostname)) return null;
	const target = new URL(url);
	target.protocol = 'https:';
	target.port = '';
	return target.href;
}

const handleHttps: Handle = async function handleHttps({ event, resolve }) {
	const target = dev || building ? null : httpsRedirect(event.url);
	return target
		? new Response(null, { status: 308, headers: { Location: target } })
		: resolve(event);
};

const handleDevOnlyRoutes: Handle = async function handleDevOnlyRoutes({ event, resolve }) {
	if (!dev && isShadcnDemoRoute(event.url.pathname)) {
		return new Response('Not found', { status: 404 });
	}
	return resolve(event);
};

/**
 * Resolves the Convex JWT for SSR: from the short-lived JWT cookie while it is
 * alive, otherwise re-minted from the Better Auth session cookie (see
 * #lib/server/convex-jwt). Without the re-mint, a tab idle past the JWT TTL is
 * bounced to /signin on the next full load although the session is valid.
 */
const handleAuth: Handle = async function handleAuth({ event, resolve }) {
	event.locals.publicAuthSnapshot = shouldUsePublicAuthSnapshot({
		routeId: event.route.id,
		pathname: event.url.pathname,
		marketingMarkdown:
			isMarkdownRequest(event.request) && matchPublicMarketingRoute(event.url.pathname) !== null
	});
	const token = await resolveConvexToken(event, {
		mintFromSession: !event.locals.publicAuthSnapshot
	});
	const visitor = isVisitor(decodeJwtPayload(token));
	event.locals.token = visitor ? undefined : token;
	event.locals.visitorToken = visitor ? token : undefined;
	return resolve(event);
};

/**
 * Reads the persisted sidebar and conversation list state so SSR paints the
 * shell at its final width and the list in its final state on reload. It is read here and not in a +layout.server.ts
 * load so prerendered marketing pages stay buildable, the same reason the JWT
 * flows through locals. A missing cookie means open.
 */
const handleSidebarState: Handle = async function handleSidebarState({ event, resolve }) {
	event.locals.sidebarOpen = event.cookies.get(SIDEBAR_COOKIE_NAME) !== 'false';
	event.locals.threadListOpen = event.cookies.get(THREAD_LIST_COOKIE_NAME) !== 'false';
	return resolve(event);
};

const handleMarketingMarkdown: Handle = async function handleMarketingMarkdown({ event, resolve }) {
	if (!['GET', 'HEAD'].includes(event.request.method)) {
		return resolve(event);
	}

	const alias = matchPublicMarketingMarkdownAlias(event.url.pathname);
	if (alias) {
		const origin = resolveSiteOrigin(event.url.origin);
		const response = createMarketingMarkdownResponse(getMarketingMarkdownDocument(alias.routeKey), {
			origin,
			pathname: alias.pagePath,
			lang: alias.lang
		});
		response.headers.set('Link', `<${origin}${alias.pagePath}>; rel="canonical"`);
		return response;
	}

	if (!isMarkdownRequest(event.request)) {
		return resolve(event);
	}

	const matchedRoute = matchPublicMarketingRoute(event.url.pathname);
	if (!matchedRoute) {
		return resolve(event);
	}

	return createMarketingMarkdownResponse(getMarketingMarkdownDocument(matchedRoute.routeKey), {
		origin: resolveSiteOrigin(event.url.origin),
		pathname: event.url.pathname,
		lang: matchedRoute.lang
	});
};

const handleDocsMarkdown: Handle = async function handleDocsMarkdown({ event, resolve }) {
	if (!['GET', 'HEAD'].includes(event.request.method) || !isMarkdownRequest(event.request)) {
		return resolve(event);
	}
	const match = matchDocsPagePath(event.url.pathname);
	const response =
		match && docsMarkdownResponse(match.lang, match.slug, resolveSiteOrigin(event.url.origin));
	return response || resolve(event);
};

interface PublicMarkdownNotFoundInput {
	method: string;
	request: Request;
	status: number;
	routeId: string | null;
	pathname: string;
	lang: string | undefined;
}

export function shouldRenderPublicMarkdownNotFound(input: PublicMarkdownNotFoundInput): boolean {
	return (
		['GET', 'HEAD'].includes(input.method) &&
		isMarkdownRequest(input.request) &&
		input.status === 404 &&
		(input.routeId === '/[[lang]]/[...path]' || input.routeId === DOCS_PAGE_ROUTE_ID) &&
		isSupportedLanguage(input.lang) &&
		!isProtectedRoute(input.pathname) &&
		!isAdminRoute(input.pathname)
	);
}

export const handlePublicMarkdownNotFound: Handle = async function handlePublicMarkdownNotFound({
	event,
	resolve
}) {
	const response = await resolve(event);
	if (
		!shouldRenderPublicMarkdownNotFound({
			method: event.request.method,
			request: event.request,
			status: response.status,
			routeId: event.route.id,
			pathname: event.url.pathname,
			lang: event.params.lang
		})
	) {
		return response;
	}

	return createPublicMarkdownNotFoundResponse(response, {
		origin: resolveSiteOrigin(event.url.origin),
		lang: event.params.lang!,
		head: event.request.method === 'HEAD'
	});
};

const handleLanguage: Handle = async function handleLanguage({ event, resolve }) {
	const pathname = event.url.pathname;

	// Routes that stay at the root or negotiate their own content
	if (shouldBypassLanguageRedirect(pathname)) {
		return resolve(event);
	}

	const langMatch = pathname.match(/^\/([a-z]{2})(\/|$)/);
	const hasLangPrefix = langMatch ? isSupportedLanguage(langMatch[1]) : false;

	// A prefixless path redirects to a prefixed one. An explicit lang_pref cookie
	// choice wins; Accept-Language is the fallback.
	if (!hasLangPrefix) {
		const preferredLang = resolveBarePathLanguage(
			event.cookies.get(LANGUAGE_COOKIE_NAME),
			event.request.headers.get('accept-language')
		);
		const basePath = pathname === '/' ? `/${preferredLang}` : `/${preferredLang}${pathname}`;
		redirect(307, `${basePath}${safeUrlSearch(event.url)}`);
	}

	return resolve(event);
};

/**
 * Substitutes the %lang% placeholder in app.html, so SSR and prerendered HTML
 * ship the right <html lang> on first paint for non-JS crawlers and screen
 * readers. The language derives from the pathname as in handleLanguage, with
 * DEFAULT_LANGUAGE for an unprefixed or unsupported path (handleLanguage
 * already 307-redirects those before render). The client-side watch in
 * +layout.svelte keeps lang in sync across SPA navigations. Reading
 * event.url.pathname is prerender-safe; only url.search and searchParams throw.
 */
const handleHtmlLang: Handle = async function handleHtmlLang({ event, resolve }) {
	const langMatch = event.url.pathname.match(/^\/([a-z]{2})(\/|$)/);
	const lang = langMatch && isSupportedLanguage(langMatch[1]) ? langMatch[1] : DEFAULT_LANGUAGE;
	return resolve(event, {
		transformPageChunk: ({ html }) => html.replace('%lang%', lang)
	});
};

/**
 * Where to send a browser arriving on a verification link that failed.
 *
 * Better Auth reports such a failure by appending its code to the destination
 * the link was minted with (`redirectOnError` in
 * better-auth/dist/api/routes/email-verification.mjs). That destination is an
 * ordinary page that knows nothing about it: a protected one bounces to sign-in
 * with the code buried inside `redirectTo`, where nothing reads it and it rides
 * into the next link, and a public one renders as if nothing happened.
 * `/en/pricing?checkout=pro` is the reachable case, the `redirectTo` the
 * pricing table writes for a signed-out visitor.
 *
 * Handling it here holds for every destination, including future ones, and
 * runs before anything renders, so no page announces a success that did not
 * occur.
 *
 * Returns null for sign-in itself, the target, which reads the code from the
 * query on its own.
 *
 * A prerendered destination never reaches this: every supported adapter answers
 * it from its static files before any hook runs, so
 * `/en/privacy?error=TOKEN_EXPIRED` would render the privacy page silently. The
 * marketing routes stay server-rendered for this and for the markdown
 * negotiation, and `scripts/check-build-output.ts` fails a build that
 * prerenders them.
 *
 * Better Auth appends the same `INVALID_TOKEN` to a failed password-reset
 * callback, so an expired reset link lands on sign-in with the same message,
 * not on a reset form that ignores the parameter. Sign-in carries the
 * forgot-password link, and the token was rejected anyway.
 */
export function verificationFailureRedirect(
	pathname: string,
	search: string,
	lang: string
): string | null {
	// Both pages report the failure themselves.
	if (/^\/[a-z]{2}\/(signin|email-change)$/.test(pathname)) return null;

	const { destination, errorCode } = splitDestinationError(pathname + search);
	if (errorCode === null) return null;

	// The outermost page is the one Better Auth appended the code to, so it names
	// the kind of link. Only a reset link is minted with the reset page.
	const resetLink = /^\/[a-z]{2}\/reset-password$/.test(pathname)
		? `&${FAILED_LINK_PARAM}=${FAILED_RESET_LINK}`
		: '';

	return `/${lang}/signin?redirectTo=${encodeURIComponent(unwrapInterstitial(destination, lang))}&error=${errorCode}${resetLink}`;
}

/**
 * The real page behind a chain of auth interstitials.
 *
 * `/email-verified` and `/reset-password` are waiting rooms, not destinations.
 * Carried forward, one tells a signed-in visitor an address was verified:
 * sign-in sends an authenticated caller straight back to `redirectTo`, and the
 * failure code is not part of that value.
 *
 * It repeats because one layer is not the limit. Sign-up accepts any
 * same-origin continuation, including another interstitial, so
 * `/en/signup?redirectTo=/en/email-verified?redirectTo=/en/app` mints a link
 * whose destination is a waiting room wrapping a waiting room. The bound
 * guarantees termination; anything deeper is not a link this app produces and
 * lands on the default.
 */
function unwrapInterstitial(destination: string, lang: string): string {
	let current = destination;

	for (let depth = 0; depth < 4; depth += 1) {
		let parsed: URL;
		try {
			parsed = new URL(current, 'https://redirect.invalid');
		} catch {
			return `/${lang}/app`;
		}

		// Include the reset page because Better Auth appends `INVALID_TOKEN` to the
		// reset callback (`requestPasswordResetCallback` in
		// better-auth/dist/api/routes/password.mjs). Without unwrapping it, a form
		// without a token would end the journey.
		if (!/^\/[a-z]{2}\/(email-verified|reset-password)$/.test(parsed.pathname)) return current;
		// Read only `redirectTo`, leaving an adjacent `token` behind instead of carrying
		// it into the destination.
		current = safeAuthDestination(parsed.searchParams.get('redirectTo') ?? '', `/${lang}/app`);
	}

	return `/${lang}/app`;
}

/**
 * Where a signed-in visitor on an auth page is sent, or null to leave them on it.
 *
 * Usually they are sent on, because the page is a sign-in form they no longer
 * need. A page carrying the report of a failed link is the exception: sign-in
 * is the only page that shows one, and the bounce would drop the parameter.
 * Better Auth rejects an expired token before it looks at the session
 * (`redirectOnError` runs ahead of any session work in
 * better-auth/dist/api/routes/email-verification.mjs), so an old verification
 * mail opened in a signed-in browser arrives here, and clicking it again gives
 * the same outcome.
 *
 * Only the four verification codes hold the visitor. An OAuth callback code
 * reaches the same parameter and page, but on a browser that just failed to
 * authenticate, not one carrying a session.
 */
export function authPageRedirect(search: string, lang: string): string | null {
	const params = new URLSearchParams(search);

	// Every value: a destination with an `error` of its own pushes the appended
	// code into second place, which is the case where the visitor would be bounced
	// past the only report of it.
	if (verificationErrorIn(params) !== null) {
		return null;
	}

	return safeAuthDestination(params.get('redirectTo') ?? '', `/${lang}/app`);
}

async function isAdmin(token: string): Promise<boolean> {
	try {
		const viewer = await createServerConvexHttpClient({ token }).query(api.users.viewer, {});
		return viewer.role === 'admin';
	} catch (error) {
		reportRecoveredFailure('[hooks] Admin lookup failed', error);
		return false;
	}
}

const authFirstPattern: Handle = async function authFirstPattern({ event, resolve }) {
	const authenticated = !!event.locals.token;
	const pathname = event.url.pathname;

	const langMatch = pathname.match(/^\/([a-z]{2})\//);
	const lang = langMatch?.[1] ?? DEFAULT_LANGUAGE;

	// Runs before every other rule, so a failed link is reported instead of being
	// wrapped into `redirectTo` by the protected-route branch below.
	// `safeUrlSearch` because the query throws while prerendering, where no such
	// URL exists.
	const verificationFailure = verificationFailureRedirect(pathname, safeUrlSearch(event.url), lang);
	if (verificationFailure !== null) {
		redirect(307, verificationFailure);
	}

	if (isAuthPage(pathname) && authenticated) {
		const destination = authPageRedirect(safeUrlSearch(event.url), lang);
		if (destination !== null) {
			redirect(307, destination);
		}
	}
	if (isProtectedRoute(pathname) && !authenticated) {
		const destination = `/${lang}/signin?redirectTo=${encodeURIComponent(event.url.pathname + safeUrlSearch(event.url))}`;
		redirect(307, destination);
	}

	if (isAdminRoute(pathname) || event.route.id?.startsWith('/[[lang]]/admin')) {
		if (!event.locals.token) {
			const destination = `/${lang}/signin?redirectTo=${encodeURIComponent(event.url.pathname + safeUrlSearch(event.url))}`;
			redirect(307, destination);
		}
		if (!(await isAdmin(event.locals.token))) {
			redirect(307, `/${lang}/app`);
		}
	}

	return resolve(event);
};

/**
 * Revalidation cache headers for unauthenticated marketing pages. It runs after
 * handleMarketingMarkdown, whose markdown responses return without resolve(),
 * so they keep their own 5-minute TTL.
 */
const handleCacheControl: Handle = async function handleCacheControl({ event, resolve }) {
	const response = await resolve(event);
	applyCacheControl(event, response);
	return response;
};

/**
 * Forwards requests through Sentry's request handler and loads the SDK lazily
 * (see #lib/monitoring/sentry), so it stays out of the server bundle and cold
 * start when PUBLIC_SENTRY_DSN is unset. The DSN is replaced statically at
 * build time, so the unset case reduces this hook to a pass-through. The loaded
 * hook also initializes the server SDK.
 */
const handleSentry: Handle = async function handleSentry({ event, resolve }) {
	if (!PUBLIC_SENTRY_DSN) {
		return resolve(event);
	}
	const sentryRequestHandle = await loadSentryHandle();
	return sentryRequestHandle ? sentryRequestHandle({ event, resolve }) : resolve(event);
};

/**
 * Security headers for responses of the application hook chain. Adapter-owned
 * normalization redirects are created outside this chain.
 */
const handleSecurityHeaders: Handle = async function handleSecurityHeaders({ event, resolve }) {
	const response = await resolve(event);
	response.headers.set('X-Content-Type-Options', 'nosniff');
	response.headers.set('X-Frame-Options', 'DENY');
	response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
	response.headers.set(
		'Permissions-Policy',
		'camera=(), microphone=(), geolocation=(), browsing-topics=(), payment=(), usb=(), serial=()'
	);
	response.headers.set('X-DNS-Prefetch-Control', 'off');
	response.headers.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
	// script-src, object-src and base-uri live in the SvelteKit csp option
	// (vite.config.ts): SvelteKit sets the Content-Security-Policy header on SSR
	// pages and a <meta> on prerendered ones. frame-ancestors cannot ride a <meta>,
	// and SvelteKit cannot set headers on prerendered static pages, so it is a
	// header here (SSR) and in _headers (prerendered). Appending
	// keeps the object-src and base-uri header SvelteKit already set on SSR pages.
	const kitCsp = response.headers.get('Content-Security-Policy');
	response.headers.set(
		'Content-Security-Policy',
		kitCsp ? `${kitCsp}; frame-ancestors 'none'` : "frame-ancestors 'none'"
	);
	response.headers.set('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
	response.headers.set('Cross-Origin-Resource-Policy', 'same-origin');
	return response;
};

export const handle = sequence(
	handleSentry,
	// Outer to every response-producing hook: negotiated Markdown and dev-only
	// 404s can return without calling resolve(), so a trailing security hook
	// would never see them.
	handleSecurityHeaders,
	handleHttps,
	handleDevOnlyRoutes,
	handleAuth,
	handleSidebarState,
	handleMarketingMarkdown,
	handleDocsMarkdown,
	handleLanguage,
	handlePublicMarkdownNotFound,
	handleHtmlLang,
	handleFontPreload,
	authFirstPattern,
	handleCacheControl
);

// Exporting handleError replaces SvelteKit's console report, and Sentry's own
// handler copies that report: both print the error's stack, whose message and
// request path can carry user input. Outside dev, the console gets a
// `server.request_failed` record of the failure's shape instead, and the
// record's diagnostic id is returned so the Sentry event names it too. Like
// SvelteKit, it stays silent for app and framework errors such as a 404.
function logServerError(input: Parameters<HandleServerError>[0]): string | undefined {
	if (input.kind === 'app' || input.kind === 'framework') return undefined;
	if (dev && input.kind === 'unknown') {
		console.error(input.error);
		return undefined;
	}
	return logFailureRecord(
		'error',
		'server.request_failed',
		{
			status: input.kind === 'unknown' ? 500 : input.error.status,
			method: input.event.request.method,
			route: input.event.route.id
		},
		input.kind === 'unknown' ? input.error : undefined
	);
}

type SentryModule = NonNullable<Awaited<ReturnType<typeof loadSentry>>>;

// Memoized Sentry module and error handler, created on the first error so the
// SDK import stays lazy.
let sentryReporting: { sentry: SentryModule; handleError: HandleServerError } | null = null;

// The line comes first, then Sentry, whose event `sentry.ts` projects onto the
// failure's shape: types, frames, route and the line's diagnostic id.
export const handleError: HandleServerError = async (input) => {
	let diagnosticId: string | undefined;
	try {
		diagnosticId = logServerError(input);
	} catch {
		// A broken console loses the line; Sentry still hears of the error.
	}
	if (!sentryReporting) {
		const sentry = await loadSentry();
		if (!sentry) return;
		// The line above is the console report, so the SDK's handler writes none.
		sentryReporting = {
			sentry,
			handleError: sentry.handleErrorWithSentry<HandleServerError>(() => {})
		};
	}
	const reporting = sentryReporting;
	return reporting.sentry.withScope((scope) => {
		if (diagnosticId) scope.setContext('correlation', { diagnosticId });
		return reporting.handleError(input);
	});
};
