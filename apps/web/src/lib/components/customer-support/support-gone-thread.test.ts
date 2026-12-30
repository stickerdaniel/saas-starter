import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConvexClient } from 'convex/browser';
import { getFunctionName, type FunctionReference } from 'convex/server';
import { ConvexError } from 'convex/values';
import type { SupportErrorCode } from '@repo/backend/confect/support/errors.ts';
import { clearPersistedChatState } from '#lib/chat/core/chat-persisted-state.ts';
import { ChatUIContext } from '#lib/chat/ui/chat-context.svelte.ts';
import { SupportContext } from './support-context.svelte.ts';

type Message = { from: string; text: string };
type Thread = { owner: string; messages: Message[] };

const refuse = (code: SupportErrorCode) => {
	throw new ConvexError({ code });
};

/** Answers in the order of `requireOwnedSupportThread`: the thread, the session, the owner. */
class SupportServer {
	readonly threads = new Map<string, Thread>();
	readonly calls: string[] = [];
	signedIn: string | null = null;
	beforeAnswer: (name: string, call: number) => void | Promise<void> = () => {};

	readonly client = {
		mutation: async (
			reference: FunctionReference<'mutation'>,
			args: { threadId: string; prompt: string }
		) => {
			const name = getFunctionName(reference).split(':')[1]!;
			this.calls.push(name);
			await this.beforeAnswer(name, this.calls.filter((call) => call === name).length);
			return name === 'getOrCreateWarmThread' ? this.#openWarmThread() : this.#receive(args);
		}
	} as unknown as ConvexClient;

	#openWarmThread() {
		const owner = this.signedIn ?? refuse('SUPPORT_AUTHENTICATION_REQUIRED');
		const unused = [...this.threads].find(
			([, thread]) => thread.owner === owner && thread.messages.length === 0
		);
		if (unused) return { threadId: unused[0] };
		const threadId = `thread-${this.calls.length}-of-${owner}`;
		this.threads.set(threadId, { owner: owner!, messages: [] });
		return { threadId };
	}

	#receive({ threadId, prompt }: { threadId: string; prompt: string }) {
		const thread = this.threads.get(threadId);
		if (!thread) return refuse('SUPPORT_THREAD_NOT_FOUND');
		if (!this.signedIn) return refuse('SUPPORT_AUTHENTICATION_REQUIRED');
		if (thread.owner !== this.signedIn) return refuse('SUPPORT_THREAD_FORBIDDEN');
		thread.messages.push({ from: this.signedIn, text: prompt });
		return {};
	}

	get received(): Array<Message & { threadId: string }> {
		return [...this.threads].flatMap(([threadId, { messages }]) =>
			messages.map((message) => ({ threadId, ...message }))
		);
	}
}

const FIRST = 'visitor-1';
const NEXT = 'visitor-2';

async function tabWithOpenComposer({ isAiUsable = true } = {}) {
	const server = new SupportServer();
	const support = new SupportContext(() => isAiUsable);
	const { conversation, navigation, composer } = support;
	const requestOwner = vi.fn(async () => {
		server.signedIn ??= NEXT;
		conversation.setUserId(server.signedIn);
	});
	const threadInUrl = vi.fn();
	navigation.setOnThreadChange(threadInUrl);
	conversation.setClient(server.client);
	conversation.setOwnerRequest(requestOwner);
	server.signedIn = FIRST;
	conversation.setUserId(FIRST);
	const view = new ChatUIContext(conversation, server.client, composer);
	support.startNewThread();
	await vi.waitFor(() => expect(conversation.threadId).not.toBeNull());
	view.activate();
	const openedThread = conversation.threadId!;
	server.calls.length = 0;
	threadInUrl.mockClear();

	const send = async (text: string) => {
		view.setInputValue(text);
		const snapshot = view.captureSendSnapshot();
		view.clearInputForSend(snapshot);
		const settle = view.beginSend(snapshot);
		const outcome = await conversation.sendMessage(server.client, text).then(
			() => 'accepted' as const,
			() => 'refused' as const
		);
		settle(outcome);
		view.activate();
		return outcome;
	};
	return { server, support, conversation, requestOwner, threadInUrl, view, openedThread, send };
}

type Tab = Awaited<ReturnType<typeof tabWithOpenComposer>>;

const deleteThread = ({ server, openedThread }: Tab) => server.threads.delete(openedThread);
const deleteVisitor = ({ server, conversation }: Tab) => {
	server.signedIn = null;
	conversation.setUserId(null);
};

describe('A support tab whose open thread is gone', () => {
	beforeEach(() => {
		localStorage.clear();
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it.each([
		[
			'the visitor and the thread are deleted',
			(tab: Tab) => {
				deleteThread(tab);
				deleteVisitor(tab);
			}
		],
		['the visitor is deleted and the thread is left', deleteVisitor],
		[
			'the visitor is deleted and the page still names it',
			(tab: Tab) => {
				deleteThread(tab);
				tab.server.signedIn = null;
			}
		],
		[
			'another tab got the next visitor',
			(tab: Tab) => {
				tab.server.signedIn = NEXT;
				tab.conversation.setUserId(NEXT);
			}
		]
	])('delivers the next message in a new thread of the next visitor when %s', async (_, happen) => {
		const tab = await tabWithOpenComposer();
		happen(tab);

		await expect(tab.send('Hello')).resolves.toBe('accepted');

		const { conversation, server, threadInUrl, view } = tab;
		expect(server.received).toEqual([
			{ threadId: conversation.threadId, from: NEXT, text: 'Hello' }
		]);
		expect(conversation.threadId).not.toBe(tab.openedThread);
		expect(conversation.conversation.threadId).toBe(conversation.threadId);
		expect(threadInUrl).toHaveBeenCalledExactlyOnceWith(conversation.threadId);
		expect(conversation).toMatchObject({ isSending: false, isAwaitingStream: true, error: null });
		expect(view.inputValue).toBe('');
	});

	it('keeps the visitor when only the unused thread was swept', async () => {
		const tab = await tabWithOpenComposer();
		deleteThread(tab);

		await expect(tab.send('Hello')).resolves.toBe('accepted');

		expect(tab.server.received).toMatchObject([{ from: FIRST, text: 'Hello' }]);
		expect(tab.requestOwner).not.toHaveBeenCalled();
	});

	it('keeps text typed while the message moves to its new thread', async () => {
		const tab = await tabWithOpenComposer();
		deleteThread(tab);
		deleteVisitor(tab);
		tab.server.beforeAnswer = (name) => {
			if (name === 'getOrCreateWarmThread') tab.view.setInputValue('One more thing');
		};

		await expect(tab.send('Hello')).resolves.toBe('accepted');

		expect(tab.conversation.threadId).not.toBe(tab.openedThread);
		expect(tab.view.inputValue).toBe('One more thing');
	});

	it('puts the text back when no new visitor is issued, and delivers it with the next try', async () => {
		const tab = await tabWithOpenComposer();
		deleteThread(tab);
		deleteVisitor(tab);
		tab.requestOwner.mockRejectedValueOnce(new Error('offline'));

		await expect(tab.send('Hello')).resolves.toBe('refused');
		expect(tab.view.inputValue).toBe('Hello');
		expect(tab.conversation).toMatchObject({ isSending: false, error: 'send_failed' });

		await expect(tab.send(tab.view.inputValue)).resolves.toBe('accepted');
		expect(tab.server.received).toMatchObject([{ from: NEXT, text: 'Hello' }]);
	});

	it('puts the text back when the new thread refuses the message too', async () => {
		const tab = await tabWithOpenComposer();
		deleteThread(tab);
		tab.server.beforeAnswer = (name, call) => {
			if (name === 'sendMessage' && call === 2) throw new ConvexError({ code: 'RATE_LIMITED' });
		};

		await expect(tab.send('Hello')).resolves.toBe('refused');
		expect(tab.view.inputValue).toBe('Hello');
		expect(tab.server.calls).toEqual(['sendMessage', 'getOrCreateWarmThread', 'sendMessage']);

		tab.server.threads.clear();
		await expect(tab.send('Hello')).resolves.toBe('accepted');
		expect(tab.server.received).toMatchObject([{ from: FIRST, text: 'Hello' }]);
	});

	it('keeps two messages sent at once in one new thread', async () => {
		const tab = await tabWithOpenComposer({ isAiUsable: false });
		deleteThread(tab);
		deleteVisitor(tab);

		const { conversation, server } = tab;
		await Promise.all([
			conversation.sendMessage(server.client, 'First'),
			conversation.sendMessage(server.client, 'Second')
		]);

		expect(server.received).toEqual([
			{ threadId: conversation.threadId, from: NEXT, text: 'First' },
			{ threadId: conversation.threadId, from: NEXT, text: 'Second' }
		]);
	});

	it('delivers the message without reopening a chat the person left', async () => {
		const tab = await tabWithOpenComposer();
		deleteThread(tab);
		tab.server.beforeAnswer = (name) => {
			if (name === 'getOrCreateWarmThread') tab.support.selectThread('thread-other');
		};

		await expect(tab.send('Hello')).resolves.toBe('accepted');

		expect(tab.server.received).toMatchObject([{ text: 'Hello' }]);
		expect(tab.conversation.threadId).toBe('thread-other');
		expect(tab.threadInUrl).toHaveBeenLastCalledWith('thread-other');
	});

	it.each(['getOrCreateWarmThread', 'sendMessage'])(
		'sends nothing for the next person when the session ends during %s',
		async (moment) => {
			const tab = await tabWithOpenComposer();
			deleteThread(tab);
			tab.server.beforeAnswer = (name) => {
				if (name !== moment) return;
				tab.server.signedIn = 'someone-else';
				clearPersistedChatState();
			};

			await expect(tab.send('Private')).resolves.toBe('refused');

			expect(tab.server.received).toEqual([]);
		}
	);

	it.each([
		['the session ended', null],
		['someone else signed in', 'someone-else']
	])('leaves a reply in a used thread unsent when %s', async (_, signedIn) => {
		const tab = await tabWithOpenComposer({ isAiUsable: false });
		await tab.send('Hello');
		tab.server.signedIn = signedIn;
		tab.server.calls.length = 0;

		await expect(tab.send('Yes, please')).resolves.toBe('refused');

		expect(tab.server.calls).toEqual(['sendMessage']);
		expect(tab.conversation.threadId).toBe(tab.openedThread);
		expect(tab.view.inputValue).toBe('Yes, please');
	});
});
