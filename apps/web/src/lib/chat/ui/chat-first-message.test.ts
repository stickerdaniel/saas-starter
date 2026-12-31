import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount, type Component } from 'svelte';
import type * as Svelte from 'svelte';
import type { ConvexClient } from 'convex/browser';
import { getFunctionName, type FunctionReference } from 'convex/server';
import type { ChatMessage } from '@repo/backend/shared/chat/core/types.ts';
import en from '@repo/product-config/src/i18n/en.json';
import AIThreadChat from '../../../routes/[[lang]]/app/ai-chat/thread-chat.svelte';
import AdminThreadChat from '../../../routes/[[lang]]/admin/support/thread-chat.svelte';
import FeedbackWidget from '../../components/customer-support/feedback-widget.svelte';
import { SupportContext } from '../../components/customer-support/support-context.svelte.ts';
import { ChatUIContext } from './chat-context.svelte.ts';
import ChatTestProvider from './test-fixtures/ChatTestProvider.svelte';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('svelte/reactivity', () => import('./test-fixtures/client-reactivity.ts'));
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));
vi.mock('#lib/chat/ui/ChatAttachments.svelte', () => ({ default: () => {} }));
vi.mock('#lib/components/message-quota-banner.svelte', () => ({ default: () => {} }));
vi.mock('svelte-sonner', () => ({ toast: { error: vi.fn() } }));
vi.mock('$app/state', () => ({ page: { data: { lang: 'en' } } }));
vi.mock('#lib/auth-client.js', () => ({
	authClient: { useSession: () => ({ subscribe: () => () => {} }) }
}));
vi.mock('#lib/hooks/use-media.svelte.ts', () => ({
	useMedia: () => ({ sm: false, lg: false, xl: false })
}));
vi.mock('@repo/ui/src/hooks/use-haptic.svelte.ts', () => ({ haptic: { trigger: vi.fn() } }));
vi.mock('#lib/components/customer-support/threads-overview.svelte', () => ({ default: () => {} }));

const PROMPT = 'Where do I change my plan?';

const savedRow: ChatMessage = {
	_creationTime: 1792671825210.6443,
	id: 'kx79206yqkv1zea8p0h7zfmqdn8gs7ha',
	key: 'm97c01c59761dp35jz89z1gn418gsg3s-0-0',
	order: 0,
	parts: [{ state: 'done', text: PROMPT, type: 'text' }],
	role: 'user',
	status: 'success',
	stepOrder: 0,
	text: PROMPT
};

function createBackend() {
	const lists = new Map<string, unknown>();
	const listeners = new Set<() => void>();
	const creation = Promise.withResolvers<{ threadId: string; notificationEmail: null }>();
	const reply = Promise.withResolvers<Record<string, unknown>>();
	const isList = (name: string) => /:listMessages/.test(name);
	const client = {
		disabled: false,
		closed: false,
		client: {
			localQueryResult: (name: string, args: { threadId?: string }) =>
				isList(name) ? lists.get(args.threadId ?? '') : undefined
		},
		onUpdate: (
			query: FunctionReference<'query'>,
			args: { threadId?: string },
			callback: (value: unknown) => void
		) => {
			const listener = () => {
				const list = isList(getFunctionName(query)) && lists.get(args.threadId ?? '');
				if (list) callback(list);
			};
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		mutation: (reference: FunctionReference<'mutation'>) =>
			getFunctionName(reference) === 'support/threads:getOrCreateWarmThread'
				? creation.promise
				: reply.promise
	};
	return {
		client: client as unknown as ConvexClient,
		creation,
		reply,
		loadList(threadId: string, page: ChatMessage[]) {
			flushSync();
			lists.set(threadId, {
				page,
				isDone: true,
				continueCursor: '',
				streams: { kind: 'list', messages: [] }
			});
			for (const listener of listeners) listener();
			flushSync();
		}
	};
}

let backend: ReturnType<typeof createBackend>;
let cleanups: Array<() => unknown>;

const textarea = () => document.querySelector('textarea')!;
const settleWork = async () => {
	await new Promise<void>((resolve) => setTimeout(resolve, 0));
	await tick();
};

function shownCopies(): number {
	return [...document.querySelectorAll('body *:not(textarea)')].filter(
		(element) => element.childElementCount === 0 && element.textContent?.trim() === PROMPT
	).length;
}

async function send(): Promise<void> {
	textarea().value = PROMPT;
	textarea().dispatchEvent(new Event('input', { bubbles: true }));
	await tick();
	document.querySelector<HTMLButtonElement>(`button[aria-label="${en.chat.aria.send}"]`)!.click();
	await tick();
}

async function show<Props extends Record<string, unknown>>(
	content: Component<Props>,
	contentProps: Props,
	supportThread?: SupportContext
): Promise<void> {
	const component = mount(ChatTestProvider<Props>, {
		target: document.body,
		props: { client: backend.client, content, contentProps, supportThread }
	});
	cleanups.unshift(() => unmount(component));
	await tick();
}

async function showNewSupportChat(): Promise<void> {
	const support = new SupportContext(() => false);
	support.conversation.setClient(backend.client);
	support.startNewThread();
	const chatUIContext = new ChatUIContext(support.conversation, backend.client, support.composer);
	cleanups.unshift(() => chatUIContext.dispose());
	await show(FeedbackWidget, { chatUIContext }, support);
}

beforeEach(() => {
	localStorage.clear();
	cleanups = [];
	backend = createBackend();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.stubGlobal(
		'matchMedia',
		vi.fn(() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
	);
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		}
	);
	Object.defineProperty(Element.prototype, 'scrollTo', { value: () => {}, configurable: true });
	Object.defineProperty(Element.prototype, 'animate', {
		value: () => ({ cancel: () => {}, finished: Promise.resolve() }),
		configurable: true
	});
});

afterEach(async () => {
	for (const cleanup of cleanups) await cleanup();
	document.body.replaceChildren();
	localStorage.clear();
	Reflect.deleteProperty(Element.prototype, 'scrollTo');
	Reflect.deleteProperty(Element.prototype, 'animate');
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('first message of a new support chat', () => {
	it('stays on screen once from the send until the saved copy replaces it', async () => {
		await showNewSupportChat();
		await send();
		expect(shownCopies()).toBe(1);
		expect(textarea().value).toBe('');

		backend.creation.resolve({ threadId: 'thread-new', notificationEmail: null });
		await settleWork();
		expect(shownCopies()).toBe(1);

		backend.reply.resolve({});
		await settleWork();
		backend.loadList('thread-new', [savedRow]);
		expect(shownCopies()).toBe(1);
	});

	it.each(['thread', 'message'] as const)(
		'goes back to the input when the %s is refused',
		async (refused) => {
			await showNewSupportChat();
			await send();
			if (refused === 'thread') backend.creation.reject(new Error('refused'));
			else {
				backend.creation.resolve({ threadId: 'thread-new', notificationEmail: null });
				backend.reply.reject(new Error('refused'));
			}
			await settleWork();

			expect(shownCopies()).toBe(0);
			expect(textarea().value).toBe(PROMPT);
		}
	);
});

describe('message sent before the thread has loaded', () => {
	it('shows once in the AI chat, also after the saved copy arrives', async () => {
		await show(AIThreadChat, { threadId: 'thread-new', hasMessagesAvailable: true });
		await send();
		expect(shownCopies()).toBe(1);

		backend.loadList('thread-new', [savedRow]);
		expect(shownCopies()).toBe(1);
	});

	it('does not show a staff reply as a message of the customer', async () => {
		await show(AdminThreadChat, { threadId: 'thread-old' });
		await send();
		expect(shownCopies()).toBe(0);
	});
});
