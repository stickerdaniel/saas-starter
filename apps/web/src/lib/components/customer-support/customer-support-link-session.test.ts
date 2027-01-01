import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { convexClient as convexAuthPlugin } from '@convex-dev/better-auth/client/plugins';
import { createAuthClient } from 'better-auth/svelte';
import type { ConvexClient } from 'convex/browser';
import { cleanStores } from 'nanostores';
import { mount, unmount } from 'svelte';
import type * as Svelte from 'svelte';
import { supportContext } from './support-context.svelte.ts';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));
vi.mock('$app/env', () => ({ browser: true, version: 'test-build' }));
vi.mock('$app/navigation', () => ({ beforeNavigate: vi.fn() }));

const state = vi.hoisted(() => ({
	authClient: undefined as unknown,
	page: {
		data: {
			lang: 'en',
			capabilitiesResolved: true,
			capabilities: {
				billing: { usable: false, reason: 'unavailable' as const },
				ai: { usable: false, reason: 'unavailable' as const }
			}
		},
		url: new URL('https://example.com/en')
	},
	urlState: { support: 'open', thread: '' }
}));
vi.mock('$app/state', () => ({ page: state.page }));
vi.mock('#lib/auth-client.js', () => ({
	get authClient() {
		return state.authClient;
	}
}));
vi.mock('#lib/components/customer-support/use-support-url-state.svelte.ts', () => ({
	useSupportUrlState: () => state.urlState
}));
vi.mock('#lib/components/customer-support/feedback-widget.svelte', async () => ({
	default: (
		await import('#lib/components/customer-support/test-fixtures/CapabilityFeedbackWidget.svelte')
	).default
}));

import ChatTestProvider from '#lib/chat/ui/test-fixtures/ChatTestProvider.svelte';
import SignedLinkSupport from './test-fixtures/SignedLinkSupport.svelte';

const THREAD = 'thread-from-link';
const SESSION = {
	session: { id: 'session-1', userId: 'user-1', token: 'token' },
	user: { id: 'user-1', email: 'ada@example.com', name: 'Ada', isAnonymous: false }
};

type Answer = () => Promise<Response>;
const signedIn: Answer = async () => Response.json(SESSION);
const signedOut: Answer = async () => Response.json(null);
const unavailable: Answer = async () => new Response(null, { status: 503 });
const offline: Answer = async () => {
	throw new TypeError('Failed to fetch');
};

let answer: Answer;
let requests: number;
let component: ReturnType<typeof mount> | undefined;

beforeEach(() => {
	requests = 0;
	state.urlState = { support: 'open', thread: THREAD };
});

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.replaceChildren();
	vi.restoreAllMocks();
});

const openLink = (first: Answer) => {
	answer = first;
	const authClient = createAuthClient({
		baseURL: 'https://example.com',
		plugins: [convexAuthPlugin()],
		fetchOptions: {
			customFetchImpl: () => answer().finally(() => requests++)
		}
	});
	onTestFinished(() => cleanStores(authClient.useSession()));
	state.authClient = authClient;
	const client = {
		disabled: false,
		closed: false,
		client: {
			localQueryResult: () => state.page.data.capabilities,
			addOnTransitionHandler: () => () => {}
		},
		getAuth: () => undefined,
		setAuth: (_fetch: unknown, onChange: (authenticated: boolean) => void) => onChange(true),
		onUpdate: () => () => {},
		mutation: vi.fn(),
		query: vi.fn(async () => ({}))
	} as unknown as ConvexClient;
	const setContext = vi.spyOn(supportContext, 'set');
	component = mount(ChatTestProvider, {
		target: document.body,
		props: {
			client,
			content: SignedLinkSupport as unknown as Svelte.Component,
			contentProps: { options: { authClient, convexClient: client } }
		}
	});
	const { navigation, conversation } = setContext.mock.calls[0]![0];
	const refusals = vi.spyOn(navigation, 'refuseLink');
	return {
		navigation,
		conversation,
		refusals,
		answerAgain(next: Answer) {
			answer = next;
			authClient.$store.notify('$sessionSignal');
		}
	};
};

it.each([
	['the server is unavailable', unavailable],
	['the browser is offline', offline]
])('keeps a link open while %s and follows it after the next answer', async (_, failing) => {
	const { navigation, conversation, refusals, answerAgain } = openLink(failing);
	await vi.waitFor(() => expect(conversation.ownerResolved).toBe(true));
	expect(requests).toBe(1);

	answerAgain(signedIn);

	await vi.waitFor(() => expect(navigation.currentView).toBe('chat'));
	expect(conversation.threadId).toBe(THREAD);
	expect(refusals).not.toHaveBeenCalled();
});

it('refuses a link once the server answers that nobody is signed in', async () => {
	const { navigation, conversation, refusals, answerAgain } = openLink(unavailable);
	await vi.waitFor(() => expect(conversation.ownerResolved).toBe(true));
	expect(refusals).not.toHaveBeenCalled();

	answerAgain(signedOut);

	await vi.waitFor(() => expect(navigation.linkRefused).toBe(true));
	expect(navigation.currentView).toBe('overview');
});
