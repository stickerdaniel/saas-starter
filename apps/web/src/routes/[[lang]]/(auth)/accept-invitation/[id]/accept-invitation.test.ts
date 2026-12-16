import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import type * as Svelte from 'svelte';
import type * as SvelteReactivity from 'svelte/reactivity';
import { getFunctionName, type FunctionReference } from 'convex/server';
import { ConvexError } from 'convex/values';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('svelte/reactivity', async () => {
	const svelte = '../../../../../../node_modules/svelte/src/reactivity';
	const server = await vi.importActual<typeof SvelteReactivity>(`${svelte}/index-server.js`);
	const client = await vi.importActual<typeof SvelteReactivity>(`${svelte}/index-client.js`);
	return { ...server, createSubscriber: client.createSubscriber };
});
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));

const NOW = Date.UTC(2026, 11, 11, 12);
const HOUR = 3_600_000;

const state = vi.hoisted(() => ({
	invitation: undefined as unknown,
	error: undefined as unknown,
	calls: [] as Array<[string, unknown]>,
	reject: undefined as unknown
}));
const navigation = vi.hoisted(() => ({ goto: vi.fn(async () => {}) }));
const auth = vi.hoisted(() => ({ signOut: vi.fn(async () => ({ error: null })) }));

vi.mock('convex-svelte', () => ({
	useConvexClient: () => ({
		mutation: (reference: FunctionReference<'mutation'>, args: unknown) => {
			state.calls.push([getFunctionName(reference), args]);
			return state.reject ? Promise.reject(state.reject) : Promise.resolve(null);
		}
	}),
	useQuery: () => ({
		get data() {
			return state.invitation;
		},
		get error() {
			return state.error;
		},
		isStale: false
	})
}));
vi.mock('#lib/auth/account-auth.svelte.ts', () => ({
	useAuth: () => ({ isLoading: false, isAuthenticated: true })
}));
vi.mock('#lib/auth-client.js', () => ({ authClient: { signOut: auth.signOut } }));
vi.mock('#lib/analytics/client.js', () => ({
	duringAuthChange: (run: () => Promise<unknown>) => run()
}));
vi.mock('$app/navigation', () => navigation);
vi.mock('$app/paths', () => ({ resolve: (path: string) => path }));
vi.mock('$app/state', () => ({
	page: {
		params: { lang: 'en', id: 'inv_1' },
		url: new URL('https://example.com/en/accept-invitation/inv_1'),
		data: { lang: 'en', viewer: { email: 'jo@northwind.test' } }
	}
}));
vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import AcceptInvitationHarness from './test-fixtures/AcceptInvitationHarness.svelte';

const valid = {
	id: 'inv_1',
	organization: { id: 'org', name: 'Northwind Studio', slug: 'northwind', logo: null },
	inviterName: 'Grace Hopper',
	role: 'admin',
	status: 'pending',
	expiresAt: NOW + 26 * HOUR
};

let component: ReturnType<typeof mount> | undefined;

async function render() {
	component = mount(AcceptInvitationHarness, { target: document.body });
	await tick();
	await vi.waitFor(() => expect(document.querySelector('h1')).not.toBeNull());
}

const text = () => document.body.textContent ?? '';
const button = (label: string) =>
	Array.from(document.querySelectorAll('button')).find(
		(candidate) => candidate.textContent?.trim() === label
	);
const link = (label: string) =>
	Array.from(document.querySelectorAll('a')).find(
		(candidate) => candidate.textContent?.trim() === label
	);

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'], now: NOW });
	state.invitation = undefined;
	state.error = undefined;
	state.reject = undefined;
	state.calls = [];
});

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.replaceChildren();
	vi.useRealTimers();
	vi.clearAllMocks();
});

describe('the accept-invitation page', () => {
	it('shows the organization, the inviter, the role and the viewer email', async () => {
		state.invitation = valid;
		await render();

		expect(document.querySelector('h1')?.textContent?.trim()).toBe('Join Northwind Studio');
		expect(text()).toContain('Grace Hopper invited you as an admin.');
		expect(text()).toContain(
			"Admins use the organization's workspace and can invite and remove members."
		);
		expect(text()).toContain('For jo@northwind.test. Expires');
		expect(text()).toContain('GH');
	});

	it('renders without the inviter clause when the inviter is unknown', async () => {
		state.invitation = { ...valid, inviterName: null, role: 'member' };
		await render();

		expect(text()).toContain('You are invited as a member.');
		expect(text()).not.toContain('invited you');
	});

	it('accepts with one call and opens the organization tab', async () => {
		state.invitation = valid;
		await render();

		button('Accept invitation')!.click();
		await vi.waitFor(() => expect(navigation.goto).toHaveBeenCalled());

		expect(state.calls).toEqual([
			['organizations/mutations:acceptInvitation', { invitationId: 'inv_1' }]
		]);
		expect(navigation.goto).toHaveBeenCalledWith('/en/app/settings?tab=organization');
	});

	it('declines and returns to the dashboard', async () => {
		state.invitation = valid;
		await render();

		button('Decline')!.click();
		await vi.waitFor(() => expect(navigation.goto).toHaveBeenCalled());

		expect(state.calls).toEqual([
			['organizations/mutations:rejectInvitation', { invitationId: 'inv_1' }]
		]);
		expect(navigation.goto).toHaveBeenCalledWith('/en/app');
	});

	it('signs out and returns through sign-in to this page for another account', async () => {
		state.invitation = valid;
		await render();

		button('Sign in with another account')!.click();
		await vi.waitFor(() => expect(navigation.goto).toHaveBeenCalled());

		expect(auth.signOut).toHaveBeenCalledOnce();
		expect(navigation.goto).toHaveBeenCalledWith(
			'/en/signin?redirectTo=%2Fen%2Faccept-invitation%2Finv_1'
		);
	});

	it('switches to the expired message when the invitation expires on an open page', async () => {
		vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW });
		state.invitation = { ...valid, expiresAt: NOW + 30_000 };
		await render();
		expect(button('Accept invitation')).toBeDefined();

		vi.advanceTimersByTime(120_000);
		await tick();

		expect(document.querySelector('h1')?.textContent?.trim()).toBe('Invitation expired');
		expect(link('Go to your dashboard')?.getAttribute('href')).toBe('/en/app');
		expect(button('Accept invitation')).toBeUndefined();
		expect(button('Decline')).toBeUndefined();
	});

	it.each([
		['a missing invitation', { error: 'INVITATION_NOT_FOUND' }, 'Invitation not found', false],
		[
			'another recipient',
			{ error: 'YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION' },
			'This invitation is for another account',
			true
		],
		[
			'an expired invitation',
			{ invitation: { ...valid, expiresAt: NOW - 1 } },
			'Invitation expired',
			false
		],
		[
			'an answered invitation',
			{ invitation: { ...valid, status: 'accepted' } },
			'Invitation no longer open',
			false
		]
	])('shows one message for %s', async (_, given, title, canSwitch) => {
		if ('error' in given) state.error = new ConvexError({ code: given.error });
		if ('invitation' in given) state.invitation = given.invitation;
		await render();

		expect(document.querySelector('h1')?.textContent?.trim()).toBe(title);
		expect(link('Go to your dashboard')?.getAttribute('href')).toBe('/en/app');
		expect(button('Accept invitation')).toBeUndefined();
		expect(button('Sign in with another account') !== undefined).toBe(canSwitch);
	});
});
