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

vi.mock('svelte', async (original) => ({
	...(await original<typeof Svelte>()),
	onDestroy: vi.fn()
}));

const { useAuth } = await import('./account-auth.svelte.ts');

const account = { id: 'a', isAnonymous: false };
const visitor = { id: 'v', isAnonymous: true };
const settled = (user: SessionUser | null) =>
	session.set({ data: user && { user }, isPending: false });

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
		state.bridgeAuthenticated = bridge;
		settled(user);
		expect(useAuth().isAuthenticated).toBe(expected);
	});

	it('keeps a visitor signed out while its session is refetched or cleared', () => {
		state.bridgeAuthenticated = true;
		settled(visitor);
		const auth = useAuth();

		session.set({ data: null, isPending: true });
		expect(auth.isAuthenticated).toBe(false);
		settled(null);
		expect(auth.isAuthenticated).toBe(false);
	});

	it('follows a visitor that signs in to an account, and an account through a refetch', () => {
		state.bridgeAuthenticated = true;
		settled(visitor);
		const auth = useAuth();

		settled(account);
		expect(auth.isAuthenticated).toBe(true);
		session.set({ data: null, isPending: true });
		expect(auth.isAuthenticated).toBe(true);
	});
});
