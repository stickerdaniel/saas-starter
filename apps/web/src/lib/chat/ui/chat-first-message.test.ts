import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount, type Component } from 'svelte';
import type * as Svelte from 'svelte';
import type { ConvexClient, OptimisticLocalStore } from 'convex/browser';
import { getFunctionName, type FunctionReference } from 'convex/server';
import type { ChatMessage } from '@repo/backend/shared/chat/core/types.ts';
import {
	AI_CHAT_GENERATION_FAILED_NOTICE,
	AI_CHAT_STOPPED_NOTICE
} from '@repo/backend/confect/constants.ts';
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

const CONNECTING = en.chat.reasoning.connecting;
const STOPPED = en.chat.notices.reply_stopped;
const FAILED = en.chat.notices.generation_failed;
const ANSWER = 'Open Billing and choose Change plan.';

const replyRow: ChatMessage = {
	...savedRow,
	_creationTime: savedRow._creationTime + 1,
	id: 'kx7bv3n0e6mfsb7nq0zx5p2yd58gr4wc',
	key: 'm97c01c59761dp35jz89z1gn418gsg3s-0-1',
	parts: [],
	role: 'assistant',
	status: 'pending',
	stepOrder: 1,
	text: ''
};
const answerRow: ChatMessage = {
	...replyRow,
	parts: [{ state: 'done', text: ANSWER, type: 'text' }],
	status: 'success',
	text: ANSWER
};
const noticeRow = (notice: string): ChatMessage => ({
	...replyRow,
	metadata: { provider: 'system', providerMetadata: { system: { notice } } },
	status: 'success'
});

const earlierTurn: ChatMessage[] = [
	['question', 'user', 'Is my card on file?'],
	['first-answer', 'assistant', 'Let me check.'],
	['second-answer', 'assistant', 'Yes, it ends in 4242.']
].map(([id, role, text], index) => ({
	...savedRow,
	_creationTime: savedRow._creationTime - 10 + index,
	id: id!,
	key: id!,
	parts: [{ state: 'done', text: text!, type: 'text' }],
	role: role as 'user' | 'assistant',
	stepOrder: index,
	text: text!
}));
const EARLIER = earlierTurn.map(({ text }) => text);
const nextTurn = (row: ChatMessage): ChatMessage => ({ ...row, id: `next-${row.id}`, order: 1 });

function createBackend() {
	const lists = new Map<string, unknown>();
	const listeners = new Set<() => void>();
	const creation = Promise.withResolvers<{ threadId: string; notificationEmail: null }>();
	const reply = Promise.withResolvers<Record<string, unknown>>();
	const retry = Promise.withResolvers<{ messageId: string; order: number }>();
	const publish = (threadId: string, list: unknown) => {
		lists.set(threadId, list);
		for (const listener of listeners) listener();
	};
	const store = {
		getQuery: (_query: unknown, { threadId }: { threadId: string }) => lists.get(threadId),
		setQuery: (_query: unknown, { threadId }: { threadId: string }, list: unknown) =>
			publish(threadId, list)
	} as unknown as OptimisticLocalStore;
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
		mutation: (
			reference: FunctionReference<'mutation'>,
			_args: unknown,
			options?: { optimisticUpdate?: (store: OptimisticLocalStore) => void }
		) => {
			const name = getFunctionName(reference);
			if (name === 'support/threads:getOrCreateWarmThread') return creation.promise;
			if (name === 'aiChat/messages:retryReply') return retry.promise;
			const saved = [...lists];
			options?.optimisticUpdate?.(store);
			return reply.promise.catch((error: unknown) => {
				for (const [threadId, list] of saved) publish(threadId, list);
				throw error;
			});
		}
	};
	return {
		client: client as unknown as ConvexClient,
		creation,
		reply,
		retry,
		loadList(threadId: string, page: ChatMessage[]) {
			flushSync();
			publish(threadId, {
				page,
				isDone: true,
				continueCursor: '',
				streams: { kind: 'list', messages: [] }
			});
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

const lastRow = () => document.querySelector('[data-tolgee-restricted]')?.lastElementChild;

function shownThread(): string[] {
	const known = [...EARLIER, PROMPT, ANSWER, CONNECTING, STOPPED, FAILED];
	return [...document.querySelectorAll('body *:not(textarea):not(.sr-only)')]
		.filter((element) => element.childElementCount === 0)
		.map((element) => element.textContent?.trim() ?? '')
		.filter((text) => known.includes(text));
}

async function press(name: string): Promise<void> {
	[...document.querySelectorAll('button')]
		.find((button) => [button.ariaLabel, button.textContent?.trim()].includes(name))!
		.click();
	await settleWork();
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

async function showNewSupportChat(): Promise<SupportContext> {
	const support = new SupportContext(() => true);
	support.conversation.setClient(backend.client);
	support.startNewThread();
	const chatUIContext = new ChatUIContext(support.conversation, backend.client, support.composer);
	cleanups.unshift(() => chatUIContext.dispose());
	await show(FeedbackWidget, { chatUIContext }, support);
	return support;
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

			expect(shownThread()).toEqual([]);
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

const showAIChat = () => show(AIThreadChat, { threadId: 'thread-new', hasMessagesAvailable: true });

const surfaces = [
	[
		'support widget',
		async () => {
			const support = await showNewSupportChat();
			support.selectThread('thread-new');
			await tick();
		}
	],
	['AI chat', showAIChat]
] as const;

describe.each(surfaces)('connecting line in the %s', (_surface, open) => {
	it('appears with the first message and stays in place until the answer', async () => {
		await open();
		await send();
		expect(shownThread()).toEqual([PROMPT, CONNECTING]);
		const line = lastRow();

		backend.loadList('thread-new', [savedRow]);
		expect(shownThread()).toEqual([PROMPT, CONNECTING]);

		backend.reply.resolve({ order: 0 });
		await settleWork();
		expect(shownThread()).toEqual([PROMPT, CONNECTING]);

		backend.loadList('thread-new', [savedRow, replyRow]);
		expect(shownThread()).toEqual([PROMPT, CONNECTING]);

		backend.loadList('thread-new', [savedRow, answerRow]);
		expect(shownThread()).toEqual([PROMPT, ANSWER]);
		expect(lastRow()).toBe(line);
	});

	it('appears with every later message below the earlier turn', async () => {
		await open();
		backend.loadList('thread-new', earlierTurn);
		await send();
		expect(shownThread()).toEqual([...EARLIER, PROMPT, CONNECTING]);
		const line = lastRow();

		backend.loadList('thread-new', [...earlierTurn, ...[savedRow, replyRow].map(nextTurn)]);
		backend.reply.resolve({ order: 1 });
		await settleWork();
		expect(shownThread()).toEqual([...EARLIER, PROMPT, CONNECTING]);

		backend.loadList('thread-new', [...earlierTurn, ...[savedRow, answerRow].map(nextTurn)]);
		expect(shownThread()).toEqual([...EARLIER, PROMPT, ANSWER]);
		expect(lastRow()).toBe(line);
	});

	it('leaves with a refused message below an unanswered one', async () => {
		await open();
		backend.loadList('thread-new', earlierTurn.slice(0, 1));
		await send();
		expect(shownThread()).toEqual([EARLIER[0], PROMPT, CONNECTING]);

		backend.reply.reject(new Error('refused'));
		await settleWork();
		expect(shownThread()).toEqual([EARLIER[0]]);
		expect(textarea().value).toBe(PROMPT);
	});
});

describe('connecting line in the AI chat', () => {
	it.each([
		['a stop', AI_CHAT_STOPPED_NOTICE, STOPPED],
		['the failure of a silent model', AI_CHAT_GENERATION_FAILED_NOTICE, FAILED]
	])('gives way to %s and returns with a retry', async (_end, notice, shown) => {
		await showAIChat();
		backend.loadList('thread-new', []);
		await send();
		backend.reply.resolve({ order: 0 });
		await settleWork();
		if (notice === AI_CHAT_STOPPED_NOTICE) await press(en.chat.aria.stop);
		backend.loadList('thread-new', [savedRow, noticeRow(notice)]);
		expect(shownThread()).toEqual([PROMPT, shown]);

		await press(en.chat.action.try_again);
		expect(shownThread()).toEqual([PROMPT, shown]);

		backend.loadList('thread-new', [nextTurn(savedRow)]);
		backend.retry.resolve({ messageId: nextTurn(savedRow).id, order: 1 });
		await settleWork();
		expect(shownThread()).toEqual([PROMPT, CONNECTING]);

		backend.loadList('thread-new', [savedRow, answerRow].map(nextTurn));
		expect(shownThread()).toEqual([PROMPT, ANSWER]);
	});
});

describe('no connecting line', () => {
	it('while a person answers the support chat', async () => {
		const support = await showNewSupportChat();
		support.selectThread('thread-new');
		support.conversation.setHandedOff(true);
		await tick();
		await send();
		expect(shownThread()).toEqual([PROMPT]);
	});

	it('once a person takes over the support chat', async () => {
		const support = await showNewSupportChat();
		await send();
		expect(shownThread()).toEqual([PROMPT, CONNECTING]);

		support.conversation.setHandedOff(true);
		await tick();
		expect(shownThread()).toEqual([PROMPT]);
	});

	it('in another conversation opened meanwhile', async () => {
		const support = await showNewSupportChat();
		support.selectThread('thread-new');
		await tick();
		await send();
		expect(shownThread()).toEqual([PROMPT, CONNECTING]);

		support.selectThread('thread-old');
		backend.loadList('thread-old', [savedRow]);
		expect(shownThread()).toEqual([PROMPT]);
	});

	it('before and after the reply of a staff member', async () => {
		await show(AdminThreadChat, { threadId: 'thread-old' });
		backend.loadList('thread-old', earlierTurn.slice(0, 1));
		expect(shownThread()).toEqual([EARLIER[0]]);

		await send();
		expect(shownThread()).toEqual([EARLIER[0], PROMPT]);
	});
});

it('keeps an email typed below one support chat out of the next', async () => {
	const support = await showNewSupportChat();
	const handoff = { ...answerRow, text: en.backend.support.handoff.response, parts: undefined };
	const emailField = () => document.querySelector<HTMLInputElement>('input[type="email"]')!;
	for (const threadId of ['thread-old', 'thread-new']) {
		support.selectThread(threadId, undefined, true);
		backend.loadList(threadId, [savedRow, { ...handoff, id: threadId }]);
	}
	emailField().value = 'ada@example.com';
	emailField().dispatchEvent(new Event('input', { bubbles: true }));
	flushSync();

	support.selectThread('thread-old', undefined, true);
	flushSync();
	expect(emailField().value).toBe('');
});
