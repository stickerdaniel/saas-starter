import { describe, expect, it, vi } from 'vitest';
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
vi.mock('#lib/auth-client.js', () => ({ authClient: { useSession: () => session } }));

const context = vi.hoisted(() => new Map<unknown, unknown>());
vi.mock('svelte', async (original) => ({
	...(await original<typeof Svelte>()),
	onDestroy: vi.fn(),
	setContext: (key: unknown, value: unknown) => context.set(key, value),
	getContext: (key: unknown) => context.get(key)
}));

const { trackSessionKind, useAuth } = await import('./account-auth.svelte.ts');

const account = { id: 'a', isAnonymous: false };
const visitor = { id: 'v', isAnonymous: true };
const settled = (user: SessionUser | null) =>
	session.set({ data: user && { user }, isPending: false });

function provided(bridgeAuthenticated: boolean, user: SessionUser | null) {
	context.clear();
	state.bridgeAuthenticated = bridgeAuthenticated;
	settled(user);
	trackSessionKind();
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

	it('follows a visitor that signs in to an account, and an account through a refetch', () => {
		provided(true, visitor);
		const mountedBefore = useAuth();

		settled(account);
		expect(mountedBefore.isAuthenticated).toBe(true);
		session.set({ data: null, isPending: true });
		expect(mountedBefore.isAuthenticated).toBe(true);
		expect(useAuth().isAuthenticated).toBe(true);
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
