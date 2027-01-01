import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, tick, unmount, type Component } from 'svelte';
import type * as Svelte from 'svelte';
import type { ConvexClient } from 'convex/browser';
import { getFunctionName, type FunctionReference } from 'convex/server';
import { ConvexError } from 'convex/values';
import { goto } from '$app/navigation';
import { AI_CHAT_ERROR_CODES } from '@repo/backend/confect/aiChat/errors.ts';
import { clearPersistedChatState } from '../core/chat-persisted-state.ts';
import ChatTestProvider from './test-fixtures/ChatTestProvider.svelte';
import AIChatPage from '../../../routes/[[lang]]/app/ai-chat/+page.svelte';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('svelte/reactivity', () => import('./test-fixtures/client-reactivity.ts'));
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));

const page = vi.hoisted(() => ({
	url: new URL('https://example.com/en/app/ai-chat?thread=thread-a'),
	params: { lang: 'en' },
	data: {
		lang: 'en',
		viewer: { _id: 'user-1', name: 'Visitor' },
		capabilitiesResolved: true,
		capabilities: { billing: { usable: true }, ai: { usable: true } }
	}
}));

vi.mock('$app/state', () => ({ page }));
vi.mock('$app/env', () => ({ browser: true, dev: true, building: false, version: 'test-build' }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidate: vi.fn(), afterNavigate: vi.fn() }));
vi.mock('$app/paths', () => ({ resolve: (path: string) => path }));
vi.mock('@stickerdaniel/convex-autumn-svelte/sveltekit', () => ({
	useCustomer: () => ({ customer: null, refetch: vi.fn() })
}));
vi.mock('#lib/components/billing/index.js', () => ({
	useBillingCheckout: () => ({ start: vi.fn(), isLoading: false })
}));
vi.mock('@repo/ui/src/hooks/use-haptic.svelte.ts', () => ({ haptic: { trigger: vi.fn() } }));
vi.mock('svelte-sonner', () => ({ toast: { error: vi.fn() } }));
vi.mock('#lib/components/SEOHead.svelte', () => ({ default: () => {} }));
vi.mock('#lib/chat/ui/ChatMessages.svelte', () => ({ default: () => {} }));
vi.mock('#lib/chat/ui/ChatAttachments.svelte', () => ({ default: () => {} }));

const LIST_MESSAGES = 'aiChat/messages:listMessages';

let component: ReturnType<typeof mount> | undefined;
let refusal: Error | undefined;
let refuseListeners: Array<(error: Error) => void>;

async function refuse(error: Error): Promise<void> {
	refusal = error;
	for (const listener of refuseListeners) listener(error);
	await tick();
}

const textarea = () => document.querySelector('textarea');
const drafts = () => JSON.parse(localStorage.getItem('drafts:ai-chat') ?? '{}');

beforeEach(async () => {
	refusal = undefined;
	refuseListeners = [];
	// `page.url` stays on the deleted chat here, so the navigation away from it stays under way.
	vi.mocked(goto)
		.mockReset()
		.mockReturnValue(new Promise(() => {}));
	vi.spyOn(console, 'error').mockImplementation(() => {});
	const client = {
		disabled: false,
		closed: false,
		client: {
			localQueryResult: (name: string) => {
				if (name === LIST_MESSAGES && refusal) throw refusal;
			}
		},
		onUpdate: (
			query: FunctionReference<'query'>,
			_args: unknown,
			_onValue: unknown,
			onError: (error: Error) => void
		) => {
			if (getFunctionName(query) === LIST_MESSAGES) refuseListeners.push(onError);
			return () => {};
		},
		query: vi.fn().mockResolvedValue({}),
		mutation: vi.fn().mockResolvedValue({ threadId: 'thread-new' })
	} as unknown as ConvexClient;
	const contentProps = { data: page.data };
	component = mount(ChatTestProvider<typeof contentProps>, {
		target: document.body,
		props: {
			client,
			content: AIChatPage as unknown as Component<typeof contentProps>,
			contentProps
		}
	});
	await vi.waitFor(() => expect(textarea()).not.toBeNull());
	textarea()!.value = 'half a question';
	textarea()!.dispatchEvent(new Event('input', { bubbles: true }));
	await tick();
});

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.replaceChildren();
	clearPersistedChatState();
	localStorage.clear();
	vi.restoreAllMocks();
});

it('moves from a deleted chat to a new one and takes the unsent text along', async () => {
	await refuse(new ConvexError({ code: AI_CHAT_ERROR_CODES.threadNotFound }));

	expect(textarea()).toBeNull();
	await vi.waitFor(() =>
		expect(vi.mocked(goto).mock.calls).toEqual([
			['/en/app/ai-chat?thread=thread-new', { reset: false, replace: true }]
		])
	);
	expect(drafts()).toEqual({ 'thread-new': 'half a question' });
});

it('stays on a chat whose messages failed to load for another reason', async () => {
	await refuse(new Error('Server Error'));

	expect(textarea()?.value).toBe('half a question');
	expect(goto).not.toHaveBeenCalled();
});
