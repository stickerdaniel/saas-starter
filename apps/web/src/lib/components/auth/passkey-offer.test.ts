import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import type * as Svelte from 'svelte';
import type * as PasskeyNudge from '#lib/utils/passkey-nudge.js';
import en from '@repo/product-config/src/i18n/en.json';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('svelte/reactivity', () =>
	vi.importActual('../../../../node_modules/svelte/src/reactivity/index-client.js')
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));
vi.mock('$app/env', () => ({ browser: true }));
vi.hoisted(() => {
	Object.defineProperty(window, 'matchMedia', {
		configurable: true,
		value: (media: string) => ({
			matches: false,
			media,
			addEventListener() {},
			removeEventListener() {}
		})
	});
	// jsdom has no Web Animations; finish each step at once so Field.Error can come and go.
	Object.defineProperty(Element.prototype, 'animate', {
		configurable: true,
		value: () => ({
			cancel() {},
			currentTime: 0,
			playState: 'finished',
			set onfinish(done: () => void) {
				queueMicrotask(done);
			}
		})
	});
});

const calls = vi.hoisted(() => ({
	create: vi.fn(),
	session: vi.fn(),
	defer: vi.fn(),
	continue: vi.fn(),
	created: vi.fn(),
	toast: vi.fn(),
	claim: vi.fn()
}));
vi.mock('#lib/auth-client.js', () => ({
	authClient: {
		getSession: calls.session,
		useSession: () => ({
			subscribe: (listener: (snapshot: unknown) => void) => {
				listener({ data: { session: { id: 'session-a' } } });
				return () => {};
			}
		})
	}
}));
vi.mock('#lib/auth-client-oauth.js', () => ({
	oauthAuthClient: { passkey: { addPasskey: calls.create } }
}));
vi.mock('convex-svelte', () => ({ useConvexClient: () => ({ mutation: calls.defer }) }));
vi.mock('svelte-sonner', () => ({ toast: { success: calls.toast } }));
vi.mock('#lib/auth/account-auth.svelte.ts', () => ({
	useAuth: () => ({ isLoading: false, isAuthenticated: true })
}));
vi.mock('#lib/utils/passkey-nudge.js', async (importOriginal) => ({
	...(await importOriginal<typeof PasskeyNudge>()),
	claimPasskeyNudge: async () => {
		await calls.claim();
		return {
			userId: 'user-a',
			sessionId: 'session-a',
			name: 'Daniel Example',
			email: 'daniel@example.com'
		};
	}
}));

import { offerPasskeyAfterOAuth, pendingPasskeyNudge } from '#lib/hooks/passkey-nudge.svelte.ts';
import {
	commitOAuthSuccessIfPending,
	pendingOAuthProvider
} from '#lib/hooks/last-auth-method.svelte.ts';
import PasskeyOfferHarness from './test-fixtures/PasskeyOfferHarness.svelte';

let component: ReturnType<typeof mount> | undefined;
function button(name: string) {
	return Array.from(document.querySelectorAll('button')).find(
		(el) => el.textContent?.trim() === name
	)!;
}
/** The form's primary action; the page and the sidebar card word it differently. */
function createButton() {
	return document.querySelector<HTMLButtonElement>('form button[type=submit]')!;
}
function nameInput() {
	return document.querySelector<HTMLInputElement>('input')!;
}
function failure() {
	return document.querySelector('[role=alert]')?.textContent;
}
async function mountOffer(sidebar: boolean, banner = false, nudge = sidebar) {
	if (nudge) pendingPasskeyNudge.current = { sessionId: 'session-a', provider: 'google' };
	component = mount(PasskeyOfferHarness, {
		target: document.body,
		props: { oncontinue: calls.continue, oncreated: calls.created, sidebar, banner }
	});
	await tick();
}
async function render(sidebar = false) {
	await mountOffer(sidebar);
	await vi.waitFor(() => expect(createButton()).not.toBeNull());
}

beforeEach(() => {
	localStorage.clear();
	localStorage.setItem('auth:last-auth-method', JSON.stringify('google'));
	calls.session.mockResolvedValue({ data: { session: { id: 'session-a' } }, error: null });
	calls.create.mockResolvedValue({ data: { id: 'registered-passkey' }, error: null });
	calls.defer.mockResolvedValue(null);
});
afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.replaceChildren();
	vi.resetAllMocks();
});

it('waits for consent, allows cancellation and retry, and confirms only verified creation', async () => {
	calls.create.mockResolvedValueOnce({
		data: null,
		error: { code: 'ERROR_CEREMONY_ABORTED', status: 400 }
	});
	await render();
	expect(calls.create).not.toHaveBeenCalled();
	createButton().click();
	await vi.waitFor(() => expect(failure()).toContain('We couldn’t finish setting up your passkey'));
	expect(calls.continue).not.toHaveBeenCalled();
	expect(calls.toast).not.toHaveBeenCalled();
	createButton().click();
	await vi.waitFor(() => expect(calls.created).toHaveBeenCalledOnce());
	expect(calls.create).toHaveBeenCalledTimes(2);
	expect(calls.toast).toHaveBeenCalledWith('Passkey added successfully');
	expect(calls.continue).not.toHaveBeenCalled();
	expect(JSON.parse(localStorage.getItem('auth:last-auth-method')!)).toBe('google');
});

it.each([
	['a server code with its own message', { data: null, error: { code: 'SESSION_NOT_FRESH' } }],
	['an unknown server code', { data: null, error: { code: 'SOMETHING_NEW', status: 500 } }],
	['a thrown error', new Error('offline')],
	['an empty server response', { data: null, error: null }]
])('reports only its generic failure for %s', async (_, outcome) => {
	if (outcome instanceof Error) calls.create.mockRejectedValue(outcome);
	else calls.create.mockResolvedValue(outcome);
	await render();
	createButton().click();
	await vi.waitFor(() => expect(failure()).toContain('We couldn’t finish setting up your passkey'));
	expect(document.body.textContent).not.toContain(en.auth.messages.session_not_fresh);
	expect(document.body.textContent).not.toContain(en.auth.messages.passkey_add_failed);
	expect(calls.created).not.toHaveBeenCalled();
	expect(calls.toast).not.toHaveBeenCalled();
});

it('does not enroll a different account after the session changes', async () => {
	calls.session.mockResolvedValue({ data: { session: { id: 'another-session' } }, error: null });
	await render();
	createButton().click();
	await vi.waitFor(() => expect(failure()).toContain('We couldn’t finish setting up your passkey'));
	expect(calls.create).not.toHaveBeenCalled();
});

it('continues after a deferral even if saving it fails', async () => {
	calls.defer.mockRejectedValue(new Error('offline'));
	await render();
	button('Not now').click();
	await vi.waitFor(() => expect(calls.continue).toHaveBeenCalledOnce());
	expect(Number(localStorage.getItem('auth:passkey-nudge:deferred:user-a'))).toBeGreaterThan(
		Date.now()
	);
	expect(calls.create).not.toHaveBeenCalled();
});

it('prefills the suggested name and registers the name the visitor typed', async () => {
	await render();
	expect(nameInput().labels?.[0]?.textContent?.trim()).toBe('Passkey name');
	expect(nameInput().value).toMatch(/^Daniel’s \S/);
	nameInput().value = 'Work laptop';
	nameInput().dispatchEvent(new Event('input', { bubbles: true }));
	createButton().click();
	await vi.waitFor(() => expect(calls.created).toHaveBeenCalledOnce());
	expect(calls.create).toHaveBeenCalledWith({ name: 'Work laptop' });
});

it('falls back to the suggested name when the field is left blank', async () => {
	await render();
	const suggested = nameInput().value;
	nameInput().value = '   ';
	nameInput().dispatchEvent(new Event('input', { bubbles: true }));
	createButton().click();
	await vi.waitFor(() => expect(calls.create).toHaveBeenCalledOnce());
	expect(calls.create).toHaveBeenCalledWith({ name: suggested });
});

it('confirms a sidebar registration with a toast and closes the offer', async () => {
	await render(true);
	expect(nameInput().value).toMatch(/^Daniel’s \S/);
	nameInput().value = 'Work laptop';
	nameInput().dispatchEvent(new Event('input', { bubbles: true }));
	createButton().click();
	await vi.waitFor(() => expect(document.querySelector('form')).toBeNull());
	expect(calls.create).toHaveBeenCalledWith({ name: 'Work laptop' });
	expect(calls.toast).toHaveBeenCalledWith('Passkey added successfully');
});

it('keeps the sidebar offer open with an announced error when registration fails', async () => {
	calls.create.mockResolvedValue({ data: null, error: { code: 'ERROR_CEREMONY_ABORTED' } });
	await render(true);
	createButton().click();
	await vi.waitFor(() => expect(failure()).toContain('We couldn’t finish setting up your passkey'));
	expect(calls.toast).not.toHaveBeenCalled();
	expect(document.querySelector('form')).not.toBeNull();
});

it('keeps the typed name and a pending registration when the sidebar card remounts', async () => {
	let finish!: (value: unknown) => void;
	calls.create.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
	await render(true);
	nameInput().value = 'Work laptop';
	nameInput().dispatchEvent(new Event('input', { bubbles: true }));
	button('Remount card').click();
	await tick();
	button('Remount card').click();
	await tick();
	expect(nameInput().value).toBe('Work laptop');
	createButton().click();
	await vi.waitFor(() => expect(calls.create).toHaveBeenCalledOnce());
	button('Remount card').click();
	await tick();
	button('Remount card').click();
	await tick();
	expect(createButton().textContent?.trim()).toBe('Please wait…');
	expect(createButton().disabled).toBe(true);
	finish({ data: { id: 'registered-passkey' }, error: null });
	await vi.waitFor(() => expect(document.querySelector('form')).toBeNull());
	expect(calls.create).toHaveBeenCalledWith({ name: 'Work laptop' });
});

it('defers the sidebar offer for the account when Not now is chosen', async () => {
	await render(true);
	button('Not now').click();
	await vi.waitFor(() => expect(document.querySelector('form')).toBeNull());
	expect(calls.defer).toHaveBeenCalledOnce();
	expect(Number(localStorage.getItem('auth:passkey-nudge:deferred:user-a'))).toBeGreaterThan(
		Date.now()
	);
	expect(calls.create).not.toHaveBeenCalled();
});

it('ignores Not now in the sidebar while a registration is pending', async () => {
	let finish!: (value: unknown) => void;
	calls.create.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
	await render(true);
	createButton().click();
	await vi.waitFor(() => expect(calls.create).toHaveBeenCalledOnce());
	await tick();
	expect(button('Not now').disabled).toBe(true);
	button('Not now').click();
	await tick();
	expect(calls.defer).not.toHaveBeenCalled();
	finish({ data: { id: 'registered-passkey' }, error: null });
	await vi.waitFor(() => expect(document.querySelector('form')).toBeNull());
	expect(calls.defer).not.toHaveBeenCalled();
});

function offerDeciding() {
	return document.querySelector('[data-testid="consent-behind"]')?.textContent === 'true';
}

it('holds the sidebar offer, unclaimed, until the consent banner closes', async () => {
	await mountOffer(true, true);
	await new Promise((resolve) => setTimeout(resolve, 20));
	expect(document.querySelector('form')).toBeNull();
	expect(calls.claim).not.toHaveBeenCalled();
	expect(pendingPasskeyNudge.current).not.toBeNull();
	button('Close banner').click();
	await vi.waitFor(() => expect(createButton()).not.toBeNull());
	expect(calls.claim).toHaveBeenCalledOnce();
});

it('keeps a started claim when the consent banner reopens mid-flight', async () => {
	let finish!: () => void;
	calls.claim.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));
	await mountOffer(true);
	await vi.waitFor(() => expect(calls.claim).toHaveBeenCalledOnce());
	button('Open banner').click();
	await tick();
	finish();
	await new Promise((resolve) => setTimeout(resolve, 20));
	expect(document.querySelector('form')).toBeNull();
	button('Close banner').click();
	await vi.waitFor(() => expect(createButton()).not.toBeNull());
	expect(calls.claim).toHaveBeenCalledOnce();
});

it('keeps the offer claim undecided while the OAuth sign-in looks up the offer', async () => {
	let answer!: (value: unknown) => void;
	calls.session.mockReturnValue(new Promise((resolve) => (answer = resolve)));
	pendingOAuthProvider.current = 'google';
	await mountOffer(true, false, false);
	expect(offerDeciding()).toBe(true);
	expect(document.querySelector('form')).toBeNull();
	const lookup = offerPasskeyAfterOAuth(commitOAuthSuccessIfPending()!);
	await tick();
	expect(pendingOAuthProvider.current).toBeNull();
	expect(offerDeciding()).toBe(true);
	expect(document.querySelector('form')).toBeNull();
	answer({ data: { session: { id: 'session-a', createdAt: new Date(0) } }, error: null });
	await lookup;
	await vi.waitFor(() => expect(offerDeciding()).toBe(false));
});
