import { describe, expect, it, vi } from 'vitest';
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

const { useAuth } = await import('./account-auth.svelte.ts');

describe('useAuth', () => {
	it.each([
		{
			session: 'a visitor session',
			bridge: true,
			user: { id: 'v', isAnonymous: true },
			expected: false
		},
		{
			session: 'an account session',
			bridge: true,
			user: { id: 'a', isAnonymous: false },
			expected: true
		},
		{
			session: 'an account from before the plugin',
			bridge: true,
			user: { id: 'a' },
			expected: true
		},
		{ session: 'a session still loading', bridge: true, user: null, expected: true },
		{ session: 'no session', bridge: false, user: null, expected: false }
	])('reports $expected for $session', ({ bridge, user, expected }) => {
		state.bridgeAuthenticated = bridge;
		session.set({ data: user && { user }, isPending: false });
		expect(useAuth().isAuthenticated).toBe(expected);
	});
});
