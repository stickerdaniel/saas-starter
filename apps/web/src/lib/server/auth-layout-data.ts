import { redirect, type ServerLoadEvent } from '@sveltejs/kit';
import * as Effect from 'effect/Effect';
import type { FunctionReturnType } from 'convex/server';
import { api } from '@repo/backend/convex/_generated/api.js';
import { toAutumnClientApi } from '#lib/billing/autumn-api-adapter.js';
import { createAutumnHandlers } from '@stickerdaniel/convex-autumn-svelte/sveltekit/server';
import { createServerConvexHttpClient } from '#lib/server/convex-http.js';
import { decodeJwtPayload } from '#lib/server/jwt.js';
import { isProtectedRoute, signInPath } from '#lib/server/auth-route.js';
import { hasBetterAuthSessionCookie, replaceRefusedToken } from '#lib/server/convex-jwt.js';
import {
	UNAVAILABLE_CAPABILITY_USABILITY,
	type PublicCapabilityUsability
} from '@repo/backend/shared/dev/features.ts';
import { fromPromise, runRequestEffect, ServerRequest } from '#lib/server/effect-runtime.js';
import { recoverWith, refusalCode } from '#lib/server/recovered-failure.js';

type JwtViewer = {
	_id: string;
	name?: string | null;
	email?: string | null;
	image?: string | null;
	role?: string;
	emailVerified?: boolean;
	createdAt?: number;
	updatedAt?: number;
	banned?: boolean;
	locale?: string;
};

type CapabilityLookup = {
	capabilities: PublicCapabilityUsability;
	capabilitiesResolved: boolean;
};

const FAILED_CAPABILITY_LOOKUP: CapabilityLookup = {
	capabilities: UNAVAILABLE_CAPABILITY_USABILITY,
	capabilitiesResolved: false
};

type LayoutViewer = FunctionReturnType<typeof api.users.viewer> | JwtViewer;

const E2E_UI = { aiChat: true, billing: true } as const;
const E2E_CUSTOMER = {
	id: 'local-e2e-customer',
	products: [],
	features: {
		ai_chat_messages: { balance: 3, included_usage: 3, usage: 0 }
	}
};

function isLocalE2E(): boolean {
	return process.env.LOCAL_E2E_RUNTIME === '1' && !!process.env.AUTH_E2E_TEST_SECRET;
}

function getViewerFromJwt(token: string | undefined): JwtViewer | null {
	const decoded = decodeJwtPayload(token);
	if (!decoded) return null;

	return {
		_id: decoded.sub,
		name: decoded.name ?? null,
		email: decoded.email ?? null,
		image: decoded.image ?? null,
		role: decoded.role,
		emailVerified: decoded.emailVerified,
		createdAt: decoded.createdAt,
		updatedAt: decoded.updatedAt,
		banned: decoded.banned,
		locale: decoded.locale
	};
}

/**
 * Informational marketing routes need the local session shape for first paint,
 * but no customer or database data. The hook decides this before the load runs,
 * so SvelteKit does not make the root load route-dependent.
 */
export function resolvePublicAuthLayoutData(event: ServerLoadEvent) {
	event.depends('app:auth');
	const isAuthenticated = !!event.locals.token;
	return {
		authState: { isAuthenticated, hasSession: hasBetterAuthSessionCookie(event) },
		autumnState: {
			customer: null,
			_timeFetched: Date.now()
		},
		viewer: getViewerFromJwt(event.locals.token),
		...FAILED_CAPABILITY_LOOKUP
	};
}

/**
 * Per-request memo for the resolved auth block, keyed on `event.locals` (one
 * object per HTTP request, shared by every server load in it).
 *
 * Without it the block can resolve more than once per data request into an
 * authed subtree: the subtree layout resolves it, AND `await parent()` in any
 * nested load force-runs the root layout load server-side even though its
 * node is skipped in the response, firing the Autumn call and Convex query a
 * second time. The WeakMap is module-level but keyed per request, so nothing
 * leaks across requests.
 */
const authDataPerRequest = new WeakMap<
	App.Locals,
	ReturnType<typeof resolveAuthLayoutDataUncached>
>();

/**
 * Resolves the auth-coupled layout data (authState, viewer, autumnState) for a
 * server load, at most once per HTTP request. Shared by the root layout
 * (marketing/auth SSR) and the /app and /admin layouts.
 *
 * Why the /app and /admin layouts resolve this again instead of relying on the
 * root layout: SvelteKit does not rerun a parent server load on client-side
 * navigation (sveltejs/kit#4426). A visitor can therefore enter the authenticated
 * subtree with root data captured before sign-in; a fork that prerenders public
 * pages freezes that unauthenticated snapshot at build time. The authenticated
 * group load resolves fresh against the live cookie on data requests and its
 * returned keys override stale root values. On a full document load the group
 * layouts defer to the root, which already ran with the cookie (see
 * authedSubtreeLayoutLoad below).
 */
export async function resolveAuthLayoutData(event: ServerLoadEvent) {
	// Deps are registered outside the memo so every calling load attaches them
	// to its own node.
	// Enables targeted invalidation via invalidate('autumn:customer') to refetch only customer data
	event.depends('autumn:customer');
	// Enables targeted invalidation when client-side auth state diverges from server state.
	// A reused root load can carry authState.isAuthenticated: false after the client
	// recovers a session from cookies. AppAuthProvider detects the mismatch and calls
	// invalidate('app:auth') to re-run this load with fresh cookies.
	event.depends('app:auth');

	// Store the promise (not the awaited value) so concurrent loads in the same
	// request share one in-flight resolution instead of racing to create two.
	let pending = authDataPerRequest.get(event.locals);
	if (!pending) {
		pending = resolveAuthLayoutDataUncached(event);
		authDataPerRequest.set(event.locals, pending);
	}

	const data = await pending;
	if (data.authState.isAuthenticated || !event.locals.token) return data;
	// The JWT outlives the session it was minted from. The guard of /app lets a
	// request in on the JWT alone, so a session that has ended is turned away here.
	// The guard of /admin reads the viewer and sends such a request to /app.
	const { pathname, search } = event.untrack(() => ({
		pathname: event.url.pathname,
		search: event.url.search
	}));
	if (isProtectedRoute(pathname)) redirect(307, signInPath(pathname, search));
	return data;
}

function resolveAuthLayoutDataUncached(event: ServerLoadEvent) {
	return runRequestEffect(event, authLayoutData);
}

const authLayoutData = Effect.gen(function* () {
	const event = yield* ServerRequest;
	// Check if JWT token exists (set by handleAuth in hooks.server.ts)
	const isAuthenticated = !!event.locals.token;
	const authState = { isAuthenticated, hasSession: hasBetterAuthSessionCookie(event) };
	const fallbackViewer = getViewerFromJwt(event.locals.token);
	const localE2E = isLocalE2E();
	let refused = false;

	// Public marketing routes never reach this block. Other routes read the public
	// projection even before sign-in so billing and AI controls have truthful state.
	const { customer, viewer, ...capabilityLookup } = yield* Effect.gen(function* () {
		const client = createServerConvexHttpClient({ token: event.locals.token });
		const viewerLookup: Effect.Effect<LayoutViewer | null> = isAuthenticated
			? fromPromise(() => client.query(api.users.viewer, {})).pipe(
					Effect.tapError((error) =>
						Effect.sync(() => {
							refused = refusalCode(error) === 'UNAUTHENTICATED';
						})
					),
					recoverWith(
						'[auth-layout-data] Viewer lookup failed, using the JWT payload',
						fallbackViewer
					)
				)
			: Effect.succeed(null);
		const billingLookup = Effect.gen(function* () {
			const lookup: CapabilityLookup = yield* fromPromise(() =>
				client.query(api.capabilities.getUsability, {})
			).pipe(
				Effect.map((capabilities) => ({ capabilities, capabilitiesResolved: true })),
				recoverWith('[auth-layout-data] Capability lookup failed', FAILED_CAPABILITY_LOOKUP)
			);
			const customer = localE2E
				? E2E_CUSTOMER
				: isAuthenticated && lookup.capabilities.billing.usable
					? yield* fromPromise(() =>
							createAutumnHandlers({
								convexApi: toAutumnClientApi(api.autumn),
								createClient: () => client
							}).getCustomer(event)
						).pipe(recoverWith('[auth-layout-data] Autumn getCustomer failed', null))
					: null;
			return { ...lookup, customer };
		});

		// Viewer loading is already in flight while capability state resolves. Autumn
		// is constructed and called only after billing is confirmed usable.
		const [billing, viewer] = yield* Effect.all([billingLookup, viewerLookup], {
			concurrency: 'unbounded'
		});
		return { ...billing, viewer };
	}).pipe(
		recoverWith('[auth-layout-data] Convex client unavailable, using the JWT payload', {
			customer: null,
			viewer: fallbackViewer,
			...FAILED_CAPABILITY_LOOKUP
		})
	);

	const sessionEnded = refused && (yield* replaceRefusedToken) === undefined;

	return {
		authState: sessionEnded ? { isAuthenticated: false, hasSession: false } : authState,
		autumnState: {
			customer: sessionEnded ? null : customer,
			_timeFetched: Date.now()
		},
		viewer: sessionEnded ? null : viewer,
		...capabilityLookup,
		localE2E: localE2E ? E2E_UI : undefined
	};
});

/**
 * Pricing consumes the live Autumn customer. Its page load runs when client
 * navigation retains a public root snapshot; on full loads the per-request
 * memo deduplicates it with the root load.
 */
export const billingPageAuthLoad = async (event: ServerLoadEvent) => resolveAuthLayoutData(event);

/**
 * Layout load for the authenticated top-level subtrees. /app and /admin
 * re-export this single function so their guard logic cannot silently diverge
 * (auth-layout-data.test.ts loads both routes).
 *
 * Overrides stale auth-coupled root data (authState, viewer, autumnState,
 * sidebarOpen, threadListOpen) when entering a protected subtree through client-side navigation.
 * Before this load existed, a pre-sign-in or prerendered root snapshot kept a
 * null viewer and dead-ended in AuthConnectionFallback ("Connecting...") until
 * a manual reload.
 *
 * A full document load (isDataRequest false) runs the whole layout chain
 * server-side, so the root layout already resolves the request cookie and is
 * authoritative. On a data request the client can retain stale root data while
 * only the newly entered subtree loads run, so this load resolves fresh
 * (deduplicated per request by resolveAuthLayoutData).
 */
export const authedSubtreeLayoutLoad = async (event: ServerLoadEvent) => {
	// Register the invalidation deps unconditionally so invalidate('app:auth')
	// and invalidate('autumn:customer') rerun this load even on the full-load
	// path where it defers to the root without resolving.
	event.depends('app:auth');
	event.depends('autumn:customer');

	if (!event.isDataRequest) {
		// Full document load: the root layout ran with the cookie and is the
		// authoritative source for the inlined page data.
		return {};
	}

	// Client-side navigation can retain stale root data, so resolve fresh against
	// the live cookie here.
	return {
		...(await resolveAuthLayoutData(event)),
		sidebarOpen: event.locals.sidebarOpen,
		threadListOpen: event.locals.threadListOpen
	};
};
