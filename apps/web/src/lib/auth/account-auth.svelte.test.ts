import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import type * as Svelte from 'svelte';
import { writable } from 'svelte/store';

type SessionUser = { id: string; isAnonymous?: boolean };

const state = vi.hoisted(() => ({ bridgeAuthenticated: false }));
const session = writable<{ data: { user: SessionUser } | null; isPending: boolean }>({
	data: null,
	isPending: true
});

vi.mock('@mmailaender/convex-better-auth-svelte/svelte', () => ({
	useAuth: () => ({
		isLoading: false,
		get isAuthenticated() {
			return state.bridgeAuthenticated;
		},
		fetchAccessToken: async () => null
	})
}));
const convex = vi.hoisted(() => ({ tokenOf: {}, answer: () => {} }));
vi.mock('convex-svelte', () => ({
	useConvexClient: () => ({
		getAuth: () => ({ token: '', decoded: convex.tokenOf }),
		client: {
			addOnTransitionHandler(handler: () => void) {
				convex.answer = handler;
				return () => true;
			}
		}
	})
}));
vi.mock('#lib/auth-client.js', () => ({ authClient: { useSession: () => session } }));

const context = vi.hoisted(() => new Map<unknown, unknown>());
vi.mock('svelte', async () => ({
	...(await vi.importActual<typeof Svelte>('../../../node_modules/svelte/src/index-client.js')),
	onDestroy: vi.fn(),
	setContext: (key: unknown, value: unknown) => context.set(key, value),
	getContext: (key: unknown) => context.get(key)
}));

const { trackSessionKind, useAuth } = await import('./account-auth.svelte.ts');

const account = { id: 'a', isAnonymous: false };
const visitor = { id: 'v', isAnonymous: true };
const settled = (user: SessionUser | null) =>
	session.set({ data: user && { user }, isPending: false });

let unmount = () => {};
afterEach(() => {
	unmount();
	vi.useRealTimers();
});

function provided(bridgeAuthenticated: boolean, user: SessionUser | null) {
	context.clear();
	state.bridgeAuthenticated = bridgeAuthenticated;
	settled(user);
	unmount = $effect.root(() => trackSessionKind());
	flushSync();
}

function convexAnswers(user: SessionUser) {
	convex.tokenOf = user;
	convex.answer();
	flushSync();
}

function signedInFromVisitor() {
	provided(true, visitor);
	convexAnswers(visitor);
	const auth = useAuth();
	expect(auth).toMatchObject({ isLoading: false, isAuthenticated: false, isVisitor: true });
	settled(account);
	flushSync();
	return auth;
}

describe('useAuth', () => {
	it.each([
		{ session: 'a visitor session', bridge: true, user: visitor, expected: false },
		{ session: 'an account session', bridge: true, user: account, expected: true },
		{
			session: 'an account from before the plugin',
			bridge: true,
			user: { id: 'a' },
			expected: true
		},
		{
			session: 'a server-confirmed account still loading',
			bridge: true,
			user: null,
			expected: true
		},
		{ session: 'no session', bridge: false, user: null, expected: false }
	])('reports $expected for $session', ({ bridge, user, expected }) => {
		provided(bridge, user);
		expect(useAuth().isAuthenticated).toBe(expected);
	});

	it('keeps a visitor signed out while its session is refetched or cleared', () => {
		provided(true, visitor);
		const mountedBefore = useAuth();

		session.set({ data: null, isPending: true });
		expect(mountedBefore.isAuthenticated).toBe(false);
		expect(useAuth().isAuthenticated).toBe(false);
		settled(null);
		expect(mountedBefore.isAuthenticated).toBe(false);
		expect(useAuth().isAuthenticated).toBe(false);
	});

	it('keeps an account signed in through a refetch', () => {
		provided(true, account);
		const mountedBefore = useAuth();

		session.set({ data: null, isPending: true });
		expect(mountedBefore.isAuthenticated).toBe(true);
		expect(useAuth().isAuthenticated).toBe(true);
	});

	it('signs a server-confirmed account in before the first answer of Convex', () => {
		provided(true, account);
		expect(useAuth()).toMatchObject({ isLoading: false, isAuthenticated: true });
	});

	it('runs an effect once for an account', () => {
		provided(true, account);
		const auth = useAuth();
		const runs: boolean[][] = [];
		const stop = $effect.root(() => {
			$effect(() => {
				runs.push([auth.isLoading, auth.isAuthenticated]);
			});
		});
		flushSync();
		convexAnswers(account);
		stop();

		expect(runs).toEqual([[false, true]]);
	});

	it('loads after a visitor signs in until Convex has the token of the account', () => {
		const auth = signedInFromVisitor();

		convexAnswers(visitor);
		expect(auth).toMatchObject({ isLoading: true, isAuthenticated: false });
		convexAnswers(account);
		expect(auth).toMatchObject({ isLoading: false, isAuthenticated: true });
	});

	it('stops loading after 20 seconds, and signs in when the token still arrives', () => {
		vi.useFakeTimers();
		const auth = signedInFromVisitor();

		vi.advanceTimersByTime(19_999);
		expect(auth).toMatchObject({ isLoading: true, isAuthenticated: false });
		vi.advanceTimersByTime(1);
		expect(auth).toMatchObject({ isLoading: false, isAuthenticated: false });
		convexAnswers(account);
		expect(auth).toMatchObject({ isLoading: false, isAuthenticated: true });
	});

	it('follows an account that becomes a visitor', () => {
		provided(true, account);
		const mountedBefore = useAuth();

		settled(visitor);
		expect(mountedBefore.isAuthenticated).toBe(false);
		expect(useAuth().isAuthenticated).toBe(false);
	});

	it('refuses to run without the provider', () => {
		context.clear();
		expect(() => useAuth()).toThrow('trackSessionKind');
	});
});
