import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type * as Svelte from 'svelte';
import { convexClient as convexAuthPlugin } from '@convex-dev/better-auth/client/plugins';
import { convex } from '@convex-dev/better-auth/plugins';
import { getAuthConfigProvider } from '@convex-dev/better-auth/auth-config';
import { createAuthClient } from 'better-auth/svelte';
import { getTestInstance } from 'better-auth/test';
import { ConvexClient } from 'convex/browser';
import { cleanStores } from 'nanostores';
import { api } from '@repo/backend/convex/_generated/api.js';
import AuthBridgeHarness from './test-fixtures/AuthBridgeHarness.svelte';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));
vi.mock('$app/navigation', () => ({ beforeNavigate: vi.fn() }));
const browser = vi.hoisted(() => ({ authClient: undefined as unknown }));
vi.mock('#lib/auth-client.js', () => ({
	get authClient() {
		return browser.authClient;
	}
}));

type SessionState = { data: unknown; isPending: boolean; isRefetching?: boolean };

function fakeSession(initial: SessionState) {
	let current = initial;
	const listeners = new Set<(state: SessionState) => void>();
	return {
		emit(next: SessionState) {
			current = next;
			for (const listener of listeners) listener(current);
		},
		store: {
			subscribe(listener: (state: SessionState) => void) {
				listeners.add(listener);
				listener(current);
				return () => listeners.delete(listener);
			}
		}
	};
}

const signInDeadline = { timeout: 10_000 };

const signal = { subscribe: (listener: () => void) => (listener(), () => {}) };

function mountBridge(session: ReturnType<typeof fakeSession>) {
	const setAuth = vi.fn();
	const component = mount(AuthBridgeHarness, {
		target: document.body.appendChild(document.createElement('div')),
		props: {
			options: {
				authClient: {
					$store: { atoms: { $sessionSignal: signal } },
					useSession: () => session.store,
					getSession: vi.fn(),
					convex: { token: vi.fn() }
				},
				convexClient: { setAuth } as unknown as ConvexClient,
				getServerState: () => ({ isAuthenticated: true })
			}
		}
	});
	flushSync();
	return { component, setAuth };
}

const cleanups: Array<() => unknown> = [];

afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
	document.body.replaceChildren();
	vi.useRealTimers();
	ConvexServer.refusesTokens = false;
	ConvexServer.refusals = 0;
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

describe('Convex auth bridge', () => {
	it('keeps the Convex token handshake when a refetch returns changed session data', () => {
		const session = fakeSession({ data: null, isPending: true });
		const { component, setAuth } = mountBridge(session);
		cleanups.push(() => unmount(component));
		const signedIn = { session: { id: 'session-1' }, user: { id: 'user-1', locale: 'en' } };

		session.emit({ data: signedIn, isPending: false });
		flushSync();
		session.emit({ data: signedIn, isPending: false, isRefetching: true });
		session.emit({
			data: { session: { id: 'session-1' }, user: { id: 'user-1', locale: 'de' } },
			isPending: false,
			isRefetching: false
		});
		flushSync();

		expect(setAuth).toHaveBeenCalledOnce();
	});
});

type ClientFrame = {
	type: string;
	tokenType?: string;
	value?: string;
	baseVersion?: number;
	requestId?: number;
	udfPath?: string;
	modifications?: Array<{ type: string; udfPath?: string }>;
};

function tokenSessionId(token: string) {
	const [, payload = ''] = token.split('.');
	const claims: { sessionId: string } = JSON.parse(Buffer.from(payload, 'base64url').toString());
	return claims.sessionId;
}

class ConvexServer {
	static current: ConvexServer;
	static refusesTokens = false;
	static refusals = 0;
	sessionId: string | undefined;
	authentications = 0;
	requests: Array<{ udfPath: string; sessionId: string | undefined }> = [];
	onopen = () => {};
	onmessage = (_event: { data: string }) => {};
	onclose = (_event: { code: number }) => {};

	constructor() {
		ConvexServer.current = this;
		queueMicrotask(() => this.onopen());
	}

	send(message: string) {
		const frame: ClientFrame = JSON.parse(message);
		for (const modification of frame.modifications ?? []) {
			if (modification.type === 'Add' && modification.udfPath) {
				this.requests.push({ udfPath: modification.udfPath, sessionId: this.sessionId });
			}
		}
		if (frame.type === 'Mutation' && frame.udfPath) {
			this.requests.push({ udfPath: frame.udfPath, sessionId: this.sessionId });
			this.reply({
				type: 'MutationResponse',
				requestId: frame.requestId,
				success: false,
				result: 'test server',
				logLines: []
			});
		}
		if (frame.type === 'Authenticate' && frame.tokenType === 'User' && ConvexServer.refusesTokens) {
			ConvexServer.refusals++;
			this.reply({
				type: 'AuthError',
				error: 'Could not verify token signature',
				baseVersion: frame.baseVersion,
				authUpdateAttempted: true
			});
			return;
		}
		if (frame.type === 'Authenticate' && frame.tokenType === 'User' && frame.value) {
			this.sessionId = tokenSessionId(frame.value);
			this.authentications++;
			const version = { querySet: 0, ts: 'AAAAAAAAAAA=', identity: frame.baseVersion };
			this.reply({
				type: 'Transition',
				startVersion: version,
				endVersion: { ...version, identity: (frame.baseVersion ?? 0) + 1 },
				modifications: []
			});
		}
	}

	close() {
		queueMicrotask(() => this.onclose({ code: 1000 }));
	}

	private reply(message: object) {
		queueMicrotask(() => this.onmessage({ data: JSON.stringify(message) }));
	}
}

async function signedInBridge({ visitor = false, refused = false } = {}) {
	ConvexServer.refusesTokens = refused;
	vi.stubEnv('CONVEX_SITE_URL', 'http://localhost:3000');
	vi.stubGlobal('Uint8Array', new TextEncoder().encode('').constructor);
	const fixture = await getTestInstance(
		{
			user: {
				additionalFields: { isAnonymous: { type: 'boolean', required: false, input: false } }
			},
			plugins: [convex({ authConfig: { providers: [getAuthConfigProvider()] } })]
		},
		{ disableTestUser: true }
	);
	const { adapter, internalAdapter } = await fixture.auth.$context;
	const { options } = adapter;
	if (!options) throw new Error('The Better Auth test adapter has no options');
	options.isRunMutationCtx = true;
	const headers = new Headers();
	const { email, name, password } = fixture.testUser;
	const signup = await fixture.client.signUp.email({
		email,
		name,
		password,
		fetchOptions: { onSuccess: fixture.sessionSetter(headers) }
	});
	expect(signup.error).toBeNull();
	if (visitor) await internalAdapter.updateUser(signup.data!.user.id, { isAnonymous: true });
	let tokenAnswer = Promise.resolve();
	const authServer = {
		requests: [] as string[],
		unanswered: [] as string[],
		reachable: (_path: string) => true,
		networkError: 'fetch failed',
		holdsSessionChecks: false
	};
	const sessionChecks = () =>
		authServer.requests.filter((path) => path.endsWith('/get-session')).length;
	const authClient = createAuthClient({
		baseURL: 'http://localhost:3000',
		plugins: [convexAuthPlugin()],
		fetchOptions: {
			customFetchImpl: async (url, init) => {
				const path = new URL(String(url)).pathname;
				authServer.requests.push(path);
				if (authServer.holdsSessionChecks && path.endsWith('/get-session')) {
					await new Promise((_, reject) =>
						init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
					);
				}
				if (!authServer.reachable(path)) {
					authServer.unanswered.push(path);
					throw new TypeError(authServer.networkError);
				}
				if (String(url).includes('/convex/token')) await tokenAnswer;
				return fixture.customFetchImpl(url, { ...init, headers });
			}
		}
	});
	browser.authClient = authClient;
	onTestFinished(() => cleanStores(authClient.useSession()));
	const convexClient = new ConvexClient('http://localhost:3000', {
		webSocketConstructor: ConvexServer as unknown as typeof WebSocket,
		unsavedChangesWarning: false
	});
	const seen: Array<{ state: string; convexSession: string | undefined }> = [];
	const bridge = mount(AuthBridgeHarness, {
		target: document.body,
		props: {
			options: { authClient, convexClient, getServerState: () => ({ isAuthenticated: !visitor }) },
			seen: (state) => seen.push({ state, convexSession: ConvexServer.current.sessionId })
		}
	});
	cleanups.push(
		() => convexClient.close(),
		() => unmount(bridge)
	);
	flushSync();
	const session = () => authClient.useSession().get();
	await vi.waitFor(() => expect(session().data?.session.id).toBeDefined(), signInDeadline);
	const initialSessionId = session().data!.session.id;
	const authenticated = () =>
		vi.waitFor(() => expect(ConvexServer.current.sessionId).toBe(initialSessionId), signInDeadline);
	if (!refused) await authenticated();
	const refetchSession = async () => {
		await session().refetch();
		flushSync();
		return session().data?.session.id;
	};
	const queryAndMutate = async () => {
		const unsubscribe = convexClient.onUpdate(api.users.viewer, {}, () => {});
		cleanups.push(unsubscribe);
		await expect(convexClient.mutation(api.users.dismissPasskeyNudge, {})).rejects.toThrow(
			'test server'
		);
		return ConvexServer.current.requests.slice(-2);
	};
	const holdToken = () => {
		const { promise, resolve } = Promise.withResolvers<void>();
		tokenAnswer = promise;
		return resolve;
	};
	return {
		fixture,
		headers,
		authServer,
		sessionChecks,
		initialSessionId,
		session,
		authenticated,
		refetchSession,
		queryAndMutate,
		seen,
		holdToken
	};
}

describe('Convex auth bridge with Better Auth', () => {
	it('keeps the Convex token handshake when a refetch returns the same session', async () => {
		const bridge = await signedInBridge();

		expect(await bridge.refetchSession()).toBe(bridge.initialSessionId);
		const requests = await bridge.queryAndMutate();

		expect(ConvexServer.current.authentications).toBe(1);
		expect(requests).toEqual([
			{ udfPath: 'users:viewer', sessionId: bridge.initialSessionId },
			{ udfPath: 'users:dismissPasskeyNudge', sessionId: bridge.initialSessionId }
		]);
	});

	it('authenticates Convex with the replacement session after a password change', async () => {
		const bridge = await signedInBridge();

		const changed = await bridge.fixture.client.changePassword({
			currentPassword: bridge.fixture.testUser.password,
			newPassword: 'replacement-password',
			revokeOtherSessions: true,
			fetchOptions: {
				headers: bridge.headers,
				onSuccess: bridge.fixture.sessionSetter(bridge.headers)
			}
		});
		expect(changed.error).toBeNull();
		const replacementSessionId = await bridge.refetchSession();
		expect(replacementSessionId).not.toBe(bridge.initialSessionId);
		const requests = await bridge.queryAndMutate();

		expect(requests).toEqual([
			{ udfPath: 'users:viewer', sessionId: replacementSessionId },
			{ udfPath: 'users:dismissPasskeyNudge', sessionId: replacementSessionId }
		]);
	});

	it('reports the account of a visitor only once Convex has its token', async () => {
		const bridge = await signedInBridge({ visitor: true });
		const credentials = { email: 'account@people.test', password: 'password-1234' };
		await bridge.fixture.client.signUp.email({ ...credentials, name: 'Account' });
		await vi.waitFor(() => expect(bridge.seen.at(-1)?.state).toBe('visitor'), signInDeadline);
		bridge.seen.length = 0;
		const answerToken = bridge.holdToken();

		await bridge.fixture.client.signIn.email({
			...credentials,
			fetchOptions: { onSuccess: bridge.fixture.sessionSetter(bridge.headers) }
		});
		const accountSessionId = await bridge.refetchSession();
		expect(bridge.seen).toEqual([{ state: 'loading', convexSession: bridge.initialSessionId }]);

		answerToken();
		await vi.waitFor(() => expect(bridge.seen).toHaveLength(2), signInDeadline);
		expect(bridge.seen[1]).toEqual({ state: 'signed in', convexSession: accountSessionId });
	});

	it('keeps an account signed in when Safari is offline at a token refresh', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
		const bridge = await signedInBridge();
		await vi.waitFor(() => expect(bridge.seen.at(-1)?.state).toBe('signed in'), signInDeadline);
		bridge.seen.length = 0;
		bridge.authServer.networkError = 'Load failed';
		bridge.authServer.reachable = () => false;
		await vi.advanceTimersByTimeAsync(900_000);
		await vi.waitFor(
			() => expect(bridge.authServer.unanswered).toContain('/api/auth/convex/token'),
			signInDeadline
		);
		await vi.advanceTimersByTimeAsync(30_000);

		bridge.authServer.requests.length = 0;
		bridge.authServer.reachable = () => true;
		await vi.advanceTimersByTimeAsync(30_000);
		await vi.waitFor(
			() => expect(bridge.authServer.requests).toContain('/api/auth/convex/token'),
			signInDeadline
		);
		await bridge.authenticated();
		expect(bridge.seen).toEqual([]);
	});

	describe('after Convex refused every token of a living session', () => {
		async function refusedBridge() {
			vi.useFakeTimers({
				toFake: ['setTimeout', 'clearTimeout'],
				shouldAdvanceTime: true
			});
			const bridge = await signedInBridge({ refused: true });
			const error = vi.spyOn(console, 'error').mockImplementation(() => {});
			onTestFinished(() => error.mockRestore());
			await vi.waitFor(() => expect(ConvexServer.refusals).toBeGreaterThan(0), signInDeadline);
			return bridge;
		}

		type RefusedBridge = Awaited<ReturnType<typeof refusedBridge>>;

		async function nextSessionCheck(bridge: RefusedBridge, checks: number) {
			await vi.advanceTimersByTimeAsync(5_000);
			await vi.waitFor(
				() => expect(bridge.sessionChecks()).toBeGreaterThan(checks),
				signInDeadline
			);
		}

		async function authenticatesOnceReachable(bridge: RefusedBridge) {
			bridge.authServer.reachable = () => true;
			await vi.advanceTimersByTimeAsync(60_000);
			await bridge.authenticated();
			expect(await bridge.queryAndMutate()).toEqual([
				{ udfPath: 'users:viewer', sessionId: bridge.initialSessionId },
				{ udfPath: 'users:dismissPasskeyNudge', sessionId: bridge.initialSessionId }
			]);
		}

		it('authenticates again once Convex accepts the tokens', async () => {
			const bridge = await refusedBridge();
			await vi.advanceTimersByTimeAsync(60_000);
			ConvexServer.refusesTokens = false;

			await vi.advanceTimersByTimeAsync(60_000);
			await bridge.authenticated();

			expect(await bridge.queryAndMutate()).toEqual([
				{ udfPath: 'users:viewer', sessionId: bridge.initialSessionId },
				{ udfPath: 'users:dismissPasskeyNudge', sessionId: bridge.initialSessionId }
			]);
		});

		it('reports an account as loading or signed out while it asks again', async () => {
			const bridge = await refusedBridge();
			await vi.waitFor(() => expect(bridge.seen.at(-1)?.state).toBe('signed out'), signInDeadline);
			bridge.seen.length = 0;
			const refusals = ConvexServer.refusals;
			await vi.advanceTimersByTimeAsync(60_000);
			await vi.waitFor(() => {
				expect(ConvexServer.refusals).toBeGreaterThan(refusals);
				expect(bridge.seen.at(-1)?.state).toBe('signed out');
			}, signInDeadline);
			expect(new Set(bridge.seen.map(({ state }) => state))).toEqual(
				new Set(['loading', 'signed out'])
			);

			bridge.seen.length = 0;
			ConvexServer.refusesTokens = false;
			await vi.advanceTimersByTimeAsync(60_000);
			await vi.waitFor(() => expect(bridge.seen.at(-1)?.state).toBe('signed in'), signInDeadline);
			expect(bridge.seen.map(({ state }) => state)).toEqual(['loading', 'signed in']);
		});

		it('keeps the session while the auth server is unreachable, then authenticates', async () => {
			const bridge = await refusedBridge();
			const checks = bridge.sessionChecks();
			bridge.authServer.reachable = () => bridge.sessionChecks() === checks;
			await nextSessionCheck(bridge, checks);
			ConvexServer.refusesTokens = false;
			await vi.advanceTimersByTimeAsync(60_000);
			expect(bridge.session().data?.session.id).toBe(bridge.initialSessionId);
			expect(bridge.authServer.unanswered).not.toContain('/api/auth/convex/token');

			await authenticatesOnceReachable(bridge);
		});

		it('authenticates after the network dropped between the session check and the token', async () => {
			const bridge = await refusedBridge();
			const checks = bridge.sessionChecks();
			bridge.authServer.reachable = (path) =>
				bridge.sessionChecks() === checks || path.endsWith('/get-session');
			await nextSessionCheck(bridge, checks);
			ConvexServer.refusesTokens = false;
			await vi.waitFor(
				() => expect(bridge.authServer.unanswered).toContain('/api/auth/convex/token'),
				signInDeadline
			);
			await vi.advanceTimersByTimeAsync(30_000);

			await authenticatesOnceReachable(bridge);
		});

		it('authenticates after another refetch overtook the check without a network', async () => {
			const bridge = await refusedBridge();
			const checks = bridge.sessionChecks();
			bridge.authServer.holdsSessionChecks = true;
			await nextSessionCheck(bridge, checks);
			ConvexServer.refusesTokens = false;
			bridge.authServer.reachable = () => false;
			void bridge.session().refetch();
			await vi.advanceTimersByTimeAsync(60_000);

			bridge.authServer.holdsSessionChecks = false;
			await authenticatesOnceReachable(bridge);
		});

		it('stops asking once the server no longer has the session', async () => {
			const bridge = await refusedBridge();
			bridge.headers.delete('cookie');
			await vi.advanceTimersByTimeAsync(60_000);
			await vi.waitFor(() => expect(bridge.session().data).toBeNull(), signInDeadline);

			const requests = bridge.authServer.requests.length;
			await vi.advanceTimersByTimeAsync(300_000);
			expect(bridge.authServer.requests).toHaveLength(requests);
		});
	});
});
