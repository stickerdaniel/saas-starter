/**
 * The mounted sign-in page, driven through its real form.
 *
 * Better Auth reads `callbackURL` twice. On a rejected password sign-in it is
 * the destination baked into the fresh verification link, and on success its
 * client would navigate to it, which this page turns off so it can check for a
 * passkey offer first. The link and the page's own navigation have to land on
 * the destination the visitor asked for once it has been validated.
 * The Better Auth side of that contract runs against a real instance in
 * src/lib/utils/__tests__/callback-url.contract.test.ts and
 * src/lib/confect/__tests__/verificationRecovery.test.ts; this file observes what
 * the page hands to it and where the page itself navigates.
 *
 * Better Auth, the session hook, and the shared auth-flow email are the only
 * replaced collaborators. Validation, URL helpers, last-method state, and the
 * Convex query all run for real.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConvexClient } from 'convex/browser';
import { cleanStores } from 'nanostores';
import { mount, tick, unmount } from 'svelte';
import type * as Svelte from 'svelte';
import type * as SvelteReactivity from 'svelte/reactivity';
import type { PasskeyNudgeUser } from '#lib/utils/passkey-nudge.js';
import en from '@repo/product-config/src/i18n/en.json';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));

// Svelte's motion module builds a MediaQuery while the field components are
// imported, before any hook could install this.
const originalMatchMedia = vi.hoisted(() => {
	const descriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia');
	Object.defineProperty(window, 'matchMedia', {
		configurable: true,
		value: (query: string) => ({
			matches: false,
			media: query,
			onchange: null,
			addEventListener() {},
			removeEventListener() {},
			addListener() {},
			removeListener() {},
			dispatchEvent: () => false
		})
	});
	return descriptor;
});

type AuthError = { code: string; message: string; status: number };
type AuthResult = { data: unknown; error: AuthError | null };
type BetterAuthEmailSignIn = ReturnType<typeof createAuthClient>['signIn']['email'];
type EmailSignIn = (
	body: Parameters<BetterAuthEmailSignIn>[0] & { callbackURL: string },
	options: Parameters<BetterAuthEmailSignIn>[1]
) => ReturnType<BetterAuthEmailSignIn>;
type SocialSignIn = (
	body: { provider: 'google' | 'github'; callbackURL: string; errorCallbackURL: string },
	options?: { onSuccess: (context: { data: { redirect: boolean; url: string } }) => void }
) => Promise<unknown>;

const state = await vi.hoisted(async () => {
	// Reactive like SvelteKit's own `page.url`, so a rewrite of the query is
	// seen by everything that derives from it.
	const { SvelteMap, SvelteURL } = await vi.importActual<typeof SvelteReactivity>(
		'../../../../../node_modules/svelte/src/reactivity/index-client.js'
	);
	// Reactive like the real hook, so the page sees the session reach Convex.
	const auth = new SvelteMap([['isAuthenticated', false]]);
	const signIn = {
		email: vi.fn<EmailSignIn>(),
		social: vi.fn<SocialSignIn>(),
		passkey: vi.fn<() => Promise<AuthResult>>()
	};
	const { createAuthClient } = await import('better-auth/svelte');
	/** What the auth server's get-session answers; null while signed out. */
	const server = { session: null as unknown };
	return {
		server,
		/** A real Better Auth client in place of the app's shared one, for its session store. */
		sharedAuth: createAuthClient({
			baseURL: 'https://example.com',
			fetchOptions: { customFetchImpl: async () => Response.json(server.session) }
		}),
		SvelteURL,
		page: {
			url: new SvelteURL('https://example.com/de/signin'),
			params: { lang: 'de' },
			data: { lang: 'de' }
		},
		auth: {
			get isAuthenticated() {
				return auth.get('isAuthenticated')!;
			},
			set isAuthenticated(value: boolean) {
				auth.set('isAuthenticated', value);
			},
			isLoading: false
		},
		/** Whether a successful password sign-in's session reaches Convex on its own. */
		sessionReachesConvex: true,
		/** The page's guard against SvelteKit navigations, as last registered. */
		beforeNavigate: null as ((navigation: { type: string; cancel: () => void }) => void) | null,
		/** The passkey check: the offered account, or null when there is no offer. */
		claim: vi.fn<() => Promise<PasskeyNudgeUser | null>>(),
		/** How the offer leaves: without a passkey, or after adding one. */
		skip: vi.fn<(destination: string) => void>(),
		enrolled: vi.fn<(destination: string) => Promise<void>>(),
		/** Overrides what `useSearchParams` reports; otherwise it mirrors the URL. */
		cachedDestination: null as string | null,
		signIn,
		oauthClient: () => ({
			oauthAuthClient: {
				signIn,
				passkey: { addPasskey: async () => ({ data: { id: 'registered' }, error: null }) }
			}
		})
	};
});

vi.mock('$app/state', () => ({ page: state.page }));
vi.mock('$app/navigation', () => ({
	beforeNavigate: (callback: NonNullable<typeof state.beforeNavigate>) => {
		state.beforeNavigate = callback;
	}
}));
vi.mock('#lib/auth-client.js', () => ({
	authClient: {
		signIn: state.signIn,
		getSession: async () => ({ data: { session: { id: 'session-a' } }, error: null }),
		$store: state.sharedAuth.$store,
		// The offer checks that it still belongs to the signed-in session.
		useSession: () => ({
			subscribe: (listener: (snapshot: unknown) => void) => {
				listener({ data: { session: { id: 'session-a' } } });
				return () => {};
			}
		})
	}
}));
vi.mock('#lib/auth/account-auth.svelte.ts', () => ({ useAuth: () => state.auth }));
vi.mock('#lib/auth-client-oauth.js', () => state.oauthClient());
vi.mock('#lib/hooks/auth-flow.svelte.ts', () => ({
	authFlowContext: { get: () => ({ email: '' }), set: () => {} }
}));
vi.mock('@repo/ui/src/hooks/use-haptic.svelte.ts', () => ({ haptic: { trigger: vi.fn() } }));
vi.mock('#lib/utils/passkey-nudge.js', () => ({
	claimPasskeyNudge: state.claim,
	deferPasskeyNudge: vi.fn(async () => {})
}));
vi.mock('#lib/components/auth/passkey-offer-navigation.js', () => ({
	skipToDestination: state.skip,
	continueAfterEnrollment: state.enrolled
}));
vi.mock('runed/kit', () => ({
	useSearchParams: () => ({
		get redirectTo() {
			return state.cachedDestination ?? state.page.url.searchParams.get('redirectTo') ?? '';
		},
		get error() {
			return state.page.url.searchParams.get('error') ?? '';
		},
		get error_description() {
			return state.page.url.searchParams.get('error_description') ?? '';
		},
		update(values: Record<string, string>) {
			for (const [key, value] of Object.entries(values)) {
				if (value) state.page.url.searchParams.set(key, value);
				else state.page.url.searchParams.delete(key);
			}
		}
	})
}));

import { createAuthClient } from 'better-auth/client';
import ChatTestProvider from '#lib/chat/ui/test-fixtures/ChatTestProvider.svelte';
import {
	clearLastSuccessfulAuthMethod,
	clearPendingOAuthProvider,
	lastSuccessfulAuthMethod,
	pendingOAuthProvider,
	setLastSuccessfulAuthMethod
} from '#lib/hooks/last-auth-method.svelte.ts';
import SignInPage from './+page.svelte';

const DESTINATION = '/de/app/settings?tab=billing#invoices';
const OFFERED: PasskeyNudgeUser = {
	userId: 'user-a',
	sessionId: 'session-a',
	name: 'Ada Example',
	email: 'ada@example.com'
};

type PageProps = { data: { oauthProviders: { google: boolean; github: boolean } } };

const originalElementAnimate = Object.getOwnPropertyDescriptor(Element.prototype, 'animate');
let locationDescriptor: PropertyDescriptor | undefined;
let navigations: string[] = [];
let component: ReturnType<typeof mount> | undefined;
let client: ConvexClient;

/** Where the page asks the browser to go. `href` itself is not configurable. */
function recordNavigation(): void {
	locationDescriptor = Object.getOwnPropertyDescriptor(window, 'location');
	const current = window.location.href;
	navigations = [];
	Object.defineProperty(window, 'location', {
		configurable: true,
		value: {
			get href() {
				return current;
			},
			set href(value: string) {
				navigations.push(value);
			}
		}
	});
}

/** Mounts the page and returns while its fallback is still up, before the gate's mount callback resumes. */
function mountSignIn(search: string, { authenticated = false } = {}): void {
	state.page.url = new state.SvelteURL(`https://example.com/de/signin${search}`);
	state.auth.isAuthenticated = authenticated;
	component = mount(ChatTestProvider<PageProps>, {
		target: document.body,
		props: {
			client,
			content: SignInPage as unknown as Svelte.Component<PageProps>,
			contentProps: { data: { oauthProviders: { google: true, github: false } } }
		}
	});
}

async function renderSignIn(...args: Parameters<typeof mountSignIn>): Promise<void> {
	mountSignIn(...args);
	await tick();
}

function withDestination(destination: string): string {
	return `?redirectTo=${encodeURIComponent(destination)}`;
}

function fieldLabelled(text: string): HTMLInputElement {
	const label = [...document.querySelectorAll('label')].find(
		(element) => element.textContent?.trim() === text
	);
	return document.getElementById(label!.htmlFor) as HTMLInputElement;
}

function button(name: string): HTMLButtonElement {
	return [...document.querySelectorAll('button')].find(
		(element) => element.textContent?.trim() === name
	)!;
}

function link(name: string): URL {
	const anchor = [...document.querySelectorAll('a')].find(
		(element) => element.textContent?.trim() === name
	)!;
	return new URL(anchor.getAttribute('href')!, 'https://example.com');
}

function type(input: HTMLInputElement, value: string): void {
	input.value = value;
	input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function submitPassword(): Promise<void> {
	type(fieldLabelled(en.auth.signin.email_label), 'ada@example.com');
	type(fieldLabelled(en.auth.signin.password_label), 'correct horse battery');
	await tick();
	button(en.auth.signin.button_signin).click();
	await vi.waitFor(() => expect(state.signIn.email).toHaveBeenCalledOnce());
}

function passwordSignInAnswers(answer: (body: Parameters<EmailSignIn>[0]) => Response): void {
	state.signIn.email.mockImplementation(async (body, options) => {
		const betterAuth = createAuthClient({
			baseURL: 'https://example.com',
			fetchOptions: { customFetchImpl: async () => answer(body) }
		});
		const result = await betterAuth.signIn.email(body, options);
		if (!result.error && state.sessionReachesConvex) {
			queueMicrotask(() => (state.auth.isAuthenticated = true));
		}
		return result;
	});
}

/** What the page handed to Better Auth's password sign-in. */
function emailRequest(): Parameters<EmailSignIn>[0] {
	expect(state.signIn.email).toHaveBeenCalledOnce();
	return state.signIn.email.mock.lastCall![0];
}

/** What the page handed to Better Auth's social sign-in. */
async function socialRequest(): Promise<Parameters<SocialSignIn>[0]> {
	await vi.waitFor(() => expect(state.signIn.social).toHaveBeenCalledOnce());
	return state.signIn.social.mock.lastCall![0];
}

/** The destination an auth-page URL carries, or null for the bare page. */
function carried(url: string): { page: string; destination: string | null } {
	const parsed = new URL(url, 'https://example.com');
	return { page: parsed.pathname, destination: parsed.searchParams.get('redirectTo') };
}

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	Object.defineProperty(Element.prototype, 'animate', {
		configurable: true,
		value: vi.fn(() => ({
			cancel: vi.fn(),
			currentTime: 0,
			effect: null,
			onfinish: null,
			playState: 'finished'
		}))
	});
	client = {
		disabled: false,
		closed: false,
		client: { localQueryResult: () => undefined },
		onUpdate: vi.fn(() => () => {}),
		mutation: vi.fn(),
		query: vi.fn()
	} as unknown as ConvexClient;
	passwordSignInAnswers((body) =>
		Response.json({
			redirect: true,
			token: 'token-a',
			url: body.callbackURL,
			user: { id: OFFERED.userId, email: body.email }
		})
	);
	state.claim.mockResolvedValue(null);
	state.signIn.social.mockResolvedValue({
		data: { url: 'https://accounts.google.com/o/oauth2', redirect: true },
		error: null
	});
	state.signIn.passkey.mockResolvedValue({ data: { session: {}, user: {} }, error: null });
	recordNavigation();
});

afterEach(async () => {
	try {
		if (component) await unmount(component);
		component = undefined;
		document.body.replaceChildren();
		clearLastSuccessfulAuthMethod();
		clearPendingOAuthProvider();
		state.cachedDestination = null;
		state.sessionReachesConvex = true;
		state.server.session = null;
		vi.clearAllMocks();
		vi.useRealTimers();
	} finally {
		if (locationDescriptor) Object.defineProperty(window, 'location', locationDescriptor);
		if (originalElementAnimate) {
			Object.defineProperty(Element.prototype, 'animate', originalElementAnimate);
		} else {
			Reflect.deleteProperty(Element.prototype, 'animate');
		}
	}
});

afterAll(() => {
	cleanStores(state.sharedAuth.useSession());
	if (originalMatchMedia) Object.defineProperty(window, 'matchMedia', originalMatchMedia);
	else Reflect.deleteProperty(window, 'matchMedia');
});

describe('sign-in page destination', () => {
	it('carries the destination through a password sign-in and then navigates to it', async () => {
		await renderSignIn(withDestination(DESTINATION));

		await submitPassword();

		const { callbackURL } = emailRequest();
		expect(carried(callbackURL)).toEqual({ page: '/de/signin', destination: DESTINATION });
		// The only navigation: Better Auth's own redirect to `callbackURL` never starts.
		await vi.waitFor(() => expect(navigations).toEqual([DESTINATION]));
	});

	it('keeps the visitor on the form when the password is rejected', async () => {
		passwordSignInAnswers(() =>
			Response.json({ code: 'INVALID_EMAIL_OR_PASSWORD', message: 'Invalid' }, { status: 401 })
		);
		await renderSignIn(withDestination(DESTINATION));

		await submitPassword();

		await vi.waitFor(() =>
			expect(document.querySelector('[role="alert"]')?.textContent).toContain(
				en.auth.messages.invalid_credentials
			)
		);
		expect(navigations).toEqual([]);
	});

	describe.each([
		['a password sign-in', ''],
		['a password sign-in that resumes an authorization', '?client_id=client-a&sig=signed']
	])('%s', (_, search) => {
		it.each([
			['a server error', () => new Response(null, { status: 500 }), 'generic_error'],
			[
				'too many requests',
				() =>
					Response.json(
						{ message: 'Too many requests. Please try again later.' },
						{ status: 429, headers: { 'X-Retry-After': '10' } }
					),
				'rate_limited'
			],
			[
				'a rejected password',
				() =>
					Response.json({ code: 'INVALID_EMAIL_OR_PASSWORD', message: 'Invalid' }, { status: 401 }),
				'invalid_credentials'
			]
		] as const)('names %s', async (_, answer, message) => {
			passwordSignInAnswers(answer);
			await renderSignIn(search);

			await submitPassword();

			await vi.waitFor(() =>
				expect(document.querySelector('[role="alert"]')?.textContent).toContain(
					en.auth.messages[message]
				)
			);
			expect(navigations).toEqual([]);
		});
	});

	it('brings a Google sign-in back to the same destination', async () => {
		await renderSignIn(withDestination(DESTINATION));

		button(en.auth.signin.oauth_google).click();

		const { provider, callbackURL, errorCallbackURL } = await socialRequest();
		expect(provider).toBe('google');
		expect(carried(callbackURL)).toEqual({ page: '/de/signin', destination: DESTINATION });
		expect(carried(errorCallbackURL)).toEqual({ page: '/de/signin', destination: DESTINATION });
	});

	it('forwards the destination to the recovery and signup links', async () => {
		await renderSignIn(withDestination(DESTINATION));

		for (const name of [en.auth.signin.forgot_password, en.auth.signin.link_signup]) {
			const target = link(name);
			expect(target.searchParams.get('redirectTo'), name).toBe(DESTINATION);
		}
		expect(link(en.auth.signin.forgot_password).pathname).toBe('/de/forgot-password');
		expect(link(en.auth.signin.link_signup).pathname).toBe('/de/signup');
	});

	/**
	 * The `useSearchParams` cache fills only in the browser, so a page reading it
	 * would ship server-rendered links without a destination. Here it disagrees
	 * with the address bar instead, which makes the wrong source visible after
	 * mounting too.
	 */
	it('reads the destination from the address bar when the params cache disagrees', async () => {
		state.cachedDestination = '/de/billing?from=params-cache';
		await renderSignIn(withDestination(DESTINATION));

		await submitPassword();

		const { callbackURL } = emailRequest();
		expect(carried(callbackURL).destination).toBe(DESTINATION);
		expect(link(en.auth.signin.link_signup).searchParams.get('redirectTo')).toBe(DESTINATION);
		await vi.waitFor(() => expect(navigations).toEqual([DESTINATION]));
	});

	it('follows the address bar when its destination changes after mounting', async () => {
		await renderSignIn(withDestination('/de/app?from=original'));

		state.page.url.searchParams.set('redirectTo', DESTINATION);
		await tick();

		for (const name of [en.auth.signin.forgot_password, en.auth.signin.link_signup]) {
			expect(link(name).searchParams.get('redirectTo'), name).toBe(DESTINATION);
		}
		await submitPassword();
		expect(carried(emailRequest().callbackURL).destination).toBe(DESTINATION);
		await vi.waitFor(() => expect(navigations).toEqual([DESTINATION]));
	});

	it('sends an off-site destination nowhere, not even into the OAuth failure URL', async () => {
		await renderSignIn(withDestination('//evil.example/steal'));

		expect(link(en.auth.signin.forgot_password).search).toBe('');
		expect(link(en.auth.signin.link_signup).search).toBe('');

		button(en.auth.signin.oauth_google).click();
		const { callbackURL, errorCallbackURL } = await socialRequest();
		expect(carried(callbackURL)).toEqual({ page: '/de/signin', destination: '/de/app' });
		expect(errorCallbackURL).toBe('/de/signin');

		await submitPassword();
		expect(carried(emailRequest().callbackURL)).toEqual({
			page: '/de/signin',
			destination: '/de/app'
		});
		await vi.waitFor(() => expect(navigations).toEqual(['/de/app']));
	});

	/**
	 * A same-origin path the page will not navigate to still rides along in the
	 * OAuth failure URL. The page it returns to narrows it again, so narrowing
	 * it here as well would only discard links that work.
	 */
	it('keeps a destination it refuses only as data in the OAuth failure URL', async () => {
		await renderSignIn(withDestination('/favicon.ico'));

		expect(link(en.auth.signin.link_signup).search).toBe('');

		button(en.auth.signin.oauth_google).click();
		const { callbackURL, errorCallbackURL } = await socialRequest();
		expect(carried(callbackURL)).toEqual({ page: '/de/signin', destination: '/de/app' });
		expect(carried(errorCallbackURL)).toEqual({ page: '/de/signin', destination: '/favicon.ico' });

		await submitPassword();
		await vi.waitFor(() => expect(navigations).toEqual(['/de/app']));
	});
});

describe('sign-in page passkey offer', () => {
	function heading(): string {
		return document.querySelector('h1')?.textContent ?? '';
	}

	async function offerShown(): Promise<void> {
		await vi.waitFor(() => expect(heading()).toContain(en.auth.passkey_nudge.title));
	}

	it('shows the offer in this card, and carries the destination past it', async () => {
		state.claim.mockResolvedValue(OFFERED);
		await renderSignIn(withDestination(DESTINATION));

		await submitPassword();
		await offerShown();
		expect(navigations).toEqual([]);

		button(en.auth.passkey_nudge.not_now).click();
		await vi.waitFor(() => expect(state.skip).toHaveBeenCalledWith(DESTINATION));
	});

	it('moves on to the destination once a passkey is added', async () => {
		state.claim.mockResolvedValue(OFFERED);
		await renderSignIn(withDestination(DESTINATION));
		await submitPassword();
		await offerShown();

		button(en.auth.passkey_nudge.create_short).click();

		await vi.waitFor(() => expect(state.enrolled).toHaveBeenCalledWith(DESTINATION));
		const ownMove = vi.fn();
		state.beforeNavigate!({ type: 'goto', cancel: ownMove });
		expect(ownMove).not.toHaveBeenCalled();
	});

	it('stays busy until the session reaches Convex, and only then checks', async () => {
		state.claim.mockResolvedValue(OFFERED);
		state.sessionReachesConvex = false;
		await renderSignIn(withDestination(DESTINATION));

		await submitPassword();
		await tick();

		expect(button(en.auth.signin.button_signin_loading).disabled).toBe(true);
		expect(state.claim).not.toHaveBeenCalled();

		state.auth.isAuthenticated = true;
		await offerShown();
		expect(state.claim).toHaveBeenCalledOnce();
		expect(navigations).toEqual([]);
	});

	/**
	 * Once the session reaches Convex, the auth provider re-runs this page's load and the
	 * server answers a signed-in visitor on /signin with a redirect that SvelteKit follows.
	 */
	it("holds the auth layout's redirect while checking and while the offer is up", async () => {
		let finishCheck!: (offer: PasskeyNudgeUser | null) => void;
		state.claim.mockReturnValue(new Promise((resolve) => (finishCheck = resolve)));
		await renderSignIn(withDestination(DESTINATION));

		await submitPassword();
		await vi.waitFor(() => expect(state.claim).toHaveBeenCalledOnce());
		const whileChecking = vi.fn();
		state.beforeNavigate!({ type: 'goto', cancel: whileChecking });
		expect(whileChecking).toHaveBeenCalledOnce();

		finishCheck(OFFERED);
		await offerShown();
		const whileOffered = vi.fn();
		state.beforeNavigate!({ type: 'goto', cancel: whileOffered });
		expect(whileOffered).toHaveBeenCalledOnce();
		// The visitor's own way out, such as the footer's Settings link, stays open.
		const followedLink = vi.fn();
		state.beforeNavigate!({ type: 'link', cancel: followedLink });
		expect(followedLink).not.toHaveBeenCalled();
	});

	it('stays put when the visitor leaves while the check runs', async () => {
		let finishCheck!: (offer: PasskeyNudgeUser | null) => void;
		state.claim.mockReturnValue(new Promise((resolve) => (finishCheck = resolve)));
		await renderSignIn(withDestination(DESTINATION));
		await submitPassword();
		await vi.waitFor(() => expect(state.claim).toHaveBeenCalledOnce());

		await unmount(component!);
		component = undefined;
		finishCheck(null);
		await tick();

		expect(navigations).toEqual([]);
	});

	it('continues without the offer when the session or the check stalls', async () => {
		state.sessionReachesConvex = false;
		await renderSignIn(withDestination(DESTINATION));
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

		await submitPassword();
		await tick();
		vi.advanceTimersByTime(6000);

		expect(navigations).toEqual([DESTINATION]);
	});

	it('leaves the offer up for as long as the visitor needs', async () => {
		state.claim.mockResolvedValue(OFFERED);
		await renderSignIn(withDestination(DESTINATION));
		await submitPassword();
		await offerShown();
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

		vi.advanceTimersByTime(60_000);

		expect(navigations).toEqual([]);
		expect(heading()).toContain(en.auth.passkey_nudge.title);
	});
});

describe('sign-in page holding a signed-in visitor', () => {
	const heldSearch = `${withDestination(DESTINATION)}&error=TOKEN_EXPIRED`;

	it('reports a failed verification link instead of navigating away', async () => {
		await renderSignIn(heldSearch, { authenticated: true });

		expect(document.querySelector('[role="alert"]')?.textContent).toContain(
			en.auth.messages.invalid_token_signed_in
		);
		// The effect that clears the code has run; the hold must outlive it.
		await vi.waitFor(() => expect(state.page.url.searchParams.has('error')).toBe(false));
		await tick();
		expect(navigations).toEqual([]);
		expect(document.querySelector('[role="alert"]')?.textContent?.trim()).toBe(
			en.auth.messages.invalid_token_signed_in
		);
	});

	it('keeps the plain report for a failed reset link after hydration', async () => {
		await renderSignIn(`${heldSearch.replace('TOKEN_EXPIRED', 'INVALID_TOKEN')}&link=reset`, {
			authenticated: true
		});

		await vi.waitFor(() => expect(state.page.url.searchParams.has('link')).toBe(false));
		await tick();
		expect(navigations).toEqual([]);
		expect(document.querySelector('[role="alert"]')?.textContent?.trim()).toBe(
			en.auth.messages.invalid_token
		);
	});

	it('lets the visitor through once they sign in with a passkey here', async () => {
		await renderSignIn(heldSearch, { authenticated: true });

		button(en.auth.signin.passkey_button).click();

		await vi.waitFor(() => expect(navigations).toEqual([DESTINATION]));
		await tick();
		expect(navigations).toEqual([DESTINATION]);
	});

	it('navigates a visitor who arrives signed in without a failed link', async () => {
		await renderSignIn(withDestination(DESTINATION), { authenticated: true });

		await vi.waitFor(() => expect(navigations).toEqual([DESTINATION]));
	});
});

describe('sign-in page passkey sign-in', () => {
	// Better Auth 1.7.26 answers verify-authentication and get-session with the same pair.
	const SIGNED_IN = {
		session: {
			id: 'session-passkey',
			token: 'session-passkey-token',
			userId: 'user-a',
			expiresAt: '2026-12-04T08:00:00.000Z',
			createdAt: '2026-11-27T08:00:00.000Z',
			updatedAt: '2026-11-27T08:00:00.000Z',
			ipAddress: '',
			userAgent: 'Mozilla/5.0',
			impersonatedBy: null
		},
		user: {
			id: 'user-a',
			name: 'Ada Example',
			email: 'ada@example.com',
			emailVerified: true,
			image: null,
			createdAt: '2026-11-01T08:00:00.000Z',
			updatedAt: '2026-11-01T08:00:00.000Z',
			role: 'user',
			banned: false,
			banReason: null,
			banExpires: null
		}
	};

	it("brings the shared session up to the passkey's new session", async () => {
		const session = state.sharedAuth.useSession();
		const unsubscribe = session.subscribe(() => {});
		try {
			await vi.waitFor(() => expect(session.get().isPending).toBe(false));
			expect(session.get().data).toBeNull();
			state.signIn.passkey.mockImplementation(async () => {
				state.server.session = SIGNED_IN;
				return { data: SIGNED_IN, error: null };
			});
			await renderSignIn(withDestination(DESTINATION));

			button(en.auth.signin.passkey_button).click();

			await vi.waitFor(() => expect(session.get().data?.session.id).toBe('session-passkey'));
			expect(navigations).toEqual([DESTINATION]);
		} finally {
			unsubscribe();
		}
	});

	it('starts no passkey prompt when the visitor leaves while the client loads', async () => {
		const load = Promise.withResolvers<void>();
		vi.doMock('#lib/auth-client-oauth.js', async () => {
			await load.promise;
			return state.oauthClient();
		});
		await renderSignIn(withDestination(DESTINATION));
		button(en.auth.signin.passkey_button).click();
		await tick();
		await unmount(component!);
		component = undefined;

		load.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
		await tick();

		expect(state.signIn.passkey).not.toHaveBeenCalled();
		expect(navigations).toEqual([]);
	});

	it('stays put when the visitor leaves during the passkey prompt', async () => {
		const prompt = Promise.withResolvers<void>();
		state.signIn.passkey.mockImplementation(async () => {
			await prompt.promise;
			state.server.session = SIGNED_IN;
			return { data: SIGNED_IN, error: null };
		});
		await renderSignIn(withDestination(DESTINATION));
		button(en.auth.signin.passkey_button).click();
		await vi.waitFor(() => expect(state.signIn.passkey).toHaveBeenCalledOnce());
		await unmount(component!);
		component = undefined;

		prompt.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
		await tick();

		expect(navigations).toEqual([]);
		expect(lastSuccessfulAuthMethod.current).toBeNull();
	});
});

describe('sign-in page once hydrated', () => {
	it('enables the form and drops the fallback that stood in for it', async () => {
		await renderSignIn('');

		await vi.waitFor(() =>
			expect(document.body.textContent).not.toContain(en.auth.gate.stalled_title)
		);
		expect(document.body.textContent).not.toContain(en.auth.gate.reload);
		expect(button(en.auth.signin.button_signin).disabled).toBe(false);
	});

	it('returns focus from the reload link to the email field', async () => {
		mountSignIn('');
		const reload = [...document.querySelectorAll('a')].find(
			(anchor) => anchor.textContent?.trim() === en.auth.gate.reload
		)!;
		reload.focus();

		await vi.waitFor(() => expect(reload.isConnected).toBe(false));
		await vi.waitFor(() =>
			expect(document.activeElement).toBe(fieldLabelled(en.auth.signin.email_label))
		);
	});

	it('leaves one way on for a held visitor, to the checked destination', async () => {
		await renderSignIn(`${withDestination(DESTINATION)}&error=TOKEN_EXPIRED`, {
			authenticated: true
		});

		await vi.waitFor(() => expect(state.page.url.searchParams.has('error')).toBe(false));
		await vi.waitFor(() =>
			expect(document.body.textContent).not.toContain(en.auth.gate.stalled_title)
		);
		const resumeLinks = [...document.querySelectorAll('a')].filter(
			(anchor) => anchor.textContent?.trim() === en.auth.signin.button_resume
		);
		expect(resumeLinks).toHaveLength(1);
		const target = link(en.auth.signin.button_resume);
		expect(target.pathname + target.search + target.hash).toBe(DESTINATION);
	});
});

describe('sign-in page OAuth start', () => {
	beforeEach(() => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		return () => logged.mockRestore();
	});

	/**
	 * Sends social sign-in through Better Auth's own client, which receives the
	 * next of `responses` for each start. A refused start then reaches the page
	 * the way the installed client hands it over: resolved, with `error` set.
	 * A successful start navigates through its default redirect plugin.
	 */
	function startsAnswer(...responses: Array<Promise<Response>>): void {
		const betterAuth = createAuthClient({
			baseURL: 'https://example.com',
			fetchOptions: { customFetchImpl: async () => responses.shift()! }
		});
		state.signIn.social.mockImplementation((body, options) =>
			betterAuth.signIn.social(body, options)
		);
	}

	function alertText(): string {
		return document.querySelector('[role="alert"]')?.textContent?.trim() ?? '';
	}

	const PROVIDER_URL = 'https://accounts.google.com/o/oauth2/v2/auth?state=attempt';

	it.each([
		{
			status: 400,
			response: () =>
				Response.json({ code: 'VALIDATION_ERROR', message: 'Invalid body' }, { status: 400 })
		},
		{ status: 503, response: () => new Response('Service Unavailable', { status: 503 }) }
	])('reports a $status and lets the visitor try again', async ({ response }) => {
		startsAnswer(Promise.resolve(response()));
		await renderSignIn('');

		button(en.auth.signin.oauth_google).click();

		await vi.waitFor(() => expect(alertText()).toBe(en.auth.messages.oauth_failed));
		expect(pendingOAuthProvider.current).toBeNull();
		expect(button(en.auth.signin.oauth_google).disabled).toBe(false);
		expect(button(en.auth.signin.button_signin).disabled).toBe(false);
		expect(navigations).toEqual([]);
	});

	it('leaves a newer attempt alone when an earlier one fails after the visitor left', async () => {
		let refuseFirst!: (response: Response) => void;
		startsAnswer(new Promise((resolve) => (refuseFirst = resolve)), new Promise(() => {}));
		await renderSignIn('');
		button(en.auth.signin.oauth_google).click();
		await vi.waitFor(() => expect(state.signIn.social).toHaveBeenCalledOnce());
		await unmount(component!);
		document.body.replaceChildren();

		await renderSignIn('');
		button(en.auth.signin.oauth_google).click();
		await vi.waitFor(() => expect(state.signIn.social).toHaveBeenCalledTimes(2));
		refuseFirst(new Response('Service Unavailable', { status: 503 }));
		await new Promise((resolve) => setTimeout(resolve, 0));
		await tick();

		expect(pendingOAuthProvider.current).toBe('google');
		expect(alertText()).toBe('');
		expect(button(en.auth.signin.oauth_google).disabled).toBe(true);
	});

	it('stores no pending provider when the visitor leaves while the resume client loads', async () => {
		const load = Promise.withResolvers<void>();
		vi.doMock('#lib/auth-client-oauth.js', async () => {
			await load.promise;
			return state.oauthClient();
		});
		await renderSignIn('?client_id=client-a&sig=signed');
		button(en.auth.signin.oauth_google).click();
		await tick();
		await unmount(component!);
		component = undefined;

		load.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
		await tick();

		expect(state.signIn.social).not.toHaveBeenCalled();
		expect(pendingOAuthProvider.current).toBeNull();
	});

	it('drops an abandoned provider when a password sign-in resumes the authorization', async () => {
		pendingOAuthProvider.current = 'google';
		setLastSuccessfulAuthMethod('google');
		await renderSignIn('?client_id=client-a&sig=signed');

		await submitPassword();

		await vi.waitFor(() => expect(navigations).toHaveLength(1));
		expect(pendingOAuthProvider.current).toBeNull();
		expect(lastSuccessfulAuthMethod.current).toBeNull();
	});

	it('records the passkey when a passkey sign-in resumes the authorization', async () => {
		pendingOAuthProvider.current = 'google';
		state.signIn.passkey.mockResolvedValue({ data: { url: '/de/oauth/consent' }, error: null });
		await renderSignIn('?client_id=client-a&sig=signed');

		button(en.auth.signin.passkey_button).click();

		await vi.waitFor(() => expect(navigations).toEqual(['/de/oauth/consent']));
		expect(pendingOAuthProvider.current).toBeNull();
		expect(lastSuccessfulAuthMethod.current).toBe('passkey');
	});

	it('sends the visitor to the provider once the start succeeds', async () => {
		startsAnswer(Promise.resolve(Response.json({ url: PROVIDER_URL, redirect: true })));
		await renderSignIn('');

		button(en.auth.signin.oauth_google).click();

		await vi.waitFor(() => expect(navigations).toEqual([PROVIDER_URL]));
	});

	it('keeps a page the visitor left from following its late start', async () => {
		let startFirst!: (response: Response) => void;
		startsAnswer(new Promise((resolve) => (startFirst = resolve)));
		await renderSignIn('');
		button(en.auth.signin.oauth_google).click();
		await vi.waitFor(() => expect(state.signIn.social).toHaveBeenCalledOnce());
		await unmount(component!);
		document.body.replaceChildren();
		await renderSignIn('');

		startFirst(Response.json({ url: PROVIDER_URL, redirect: true }));
		await new Promise((resolve) => setTimeout(resolve, 0));
		await tick();

		expect(navigations).toEqual([]);
	});
});
