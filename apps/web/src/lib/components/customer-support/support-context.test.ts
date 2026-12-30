import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConvexClient } from 'convex/browser';
import { SupportContext } from './support-context.svelte.ts';

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((res) => {
		resolve = res;
	});
	return { promise, resolve };
}

function clientWith(mutation: ReturnType<typeof vi.fn>): ConvexClient {
	return { mutation, onUpdate: () => () => {} } as unknown as ConvexClient;
}

describe('SupportContext', () => {
	beforeEach(() => {
		localStorage.clear();
	});

	it('coordinates thread selection across conversation and navigation', () => {
		const support = new SupportContext();
		const onThreadChange = vi.fn();
		support.navigation.setOnThreadChange(onThreadChange);

		support.selectThread(
			'thread-1',
			'Kai',
			true,
			{ name: 'Admin', image: null },
			'mail@example.com'
		);

		expect(support.conversation.threadId).toBe('thread-1');
		expect(support.conversation.threadAgentName).toBe('Kai');
		expect(support.conversation.isHandedOff).toBe(true);
		expect(support.conversation.notificationEmail).toBe('mail@example.com');
		expect(support.conversation.isNewConversation).toBe(false);
		expect(support.navigation.currentView).toBe('chat');
		expect(onThreadChange).toHaveBeenCalledWith('thread-1');
	});

	it('adopts a URL-selected identity without echoing the URL callback', () => {
		const support = new SupportContext();
		const onThreadChange = vi.fn();
		support.navigation.setOnThreadChange(onThreadChange);
		support.conversation.setThread(
			'thread-old',
			'Kai',
			true,
			{ name: 'Admin', image: null },
			'mail@example.com'
		);

		support.selectThreadFromUrl('thread-url', {
			isHandedOff: false,
			assignedAdmin: undefined,
			notificationEmail: 'url@example.com'
		});

		expect(support.conversation.threadId).toBe('thread-url');
		expect(support.conversation.threadAgentName).toBeUndefined();
		expect(support.conversation.isHandedOff).toBe(false);
		expect(support.conversation.assignedAdmin).toBeUndefined();
		expect(support.conversation.notificationEmail).toBe('url@example.com');
		expect(support.navigation.currentView).toBe('chat');
		expect(support.navigation.skipAnimation).toBe(true);
		expect(onThreadChange).not.toHaveBeenCalled();
	});

	it('opens the widget on an established conversation', () => {
		const support = new SupportContext();

		support.requestWidgetOpen();
		expect(support.navigation.shouldOpenWidget).toBe(true);
		expect(support.navigation.currentView).toBe('overview');

		support.navigation.clearWidgetOpenRequest();
		support.conversation.setThread('thread-1');
		support.requestWidgetOpen();
		expect(support.navigation.shouldOpenWidget).toBe(true);
		expect(support.navigation.currentView).toBe('chat');
	});

	it('does not adopt a warm thread after leaving and re-entering chat', async () => {
		const warmThread = deferred<{ threadId: string }>();
		const mutation = vi.fn(() => warmThread.promise);
		const client = clientWith(mutation);
		const support = new SupportContext();
		support.conversation.setClient(client);
		support.startNewThread();
		const acquisition = support.conversation.ensureThread(client);

		support.goBack();
		support.navigation.showChat();
		warmThread.resolve({ threadId: 'thread-stale-navigation' });

		await expect(acquisition).resolves.toBe('thread-stale-navigation');
		expect(support.conversation.threadId).toBeNull();
	});

	it('leaves a compose send unsent and off screen when the widget falls back to the overview', async () => {
		const warmThread = deferred<{ threadId: string }>();
		const mutation = vi.fn().mockReturnValueOnce(warmThread.promise).mockResolvedValue({});
		const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const support = new SupportContext();
		const onThreadChange = vi.fn();
		support.navigation.setOnThreadChange(onThreadChange);
		support.startNewThread();
		onThreadChange.mockClear();

		const send = support.conversation.sendMessage(clientWith(mutation), 'hello');
		support.navigation.setView('overview');
		warmThread.resolve({ threadId: 'thread-late' });

		await expect(send).rejects.toThrow('Support conversation changed');
		expect(support.navigation.currentView).toBe('overview');
		expect(support.conversation.threadId).toBeNull();
		expect(support.conversation.isSending).toBe(false);
		expect(onThreadChange).not.toHaveBeenCalled();
		expect(mutation).toHaveBeenCalledOnce();
		errorSpy.mockRestore();
	});

	it('does not adopt a warm thread after the widget falls back to the overview', async () => {
		const warmThread = deferred<{ threadId: string }>();
		const client = clientWith(vi.fn(() => warmThread.promise));
		const support = new SupportContext();
		support.startNewThread();
		const acquisition = support.conversation.ensureThread(client);

		support.navigation.setView('overview');
		support.navigation.showChat();
		warmThread.resolve({ threadId: 'thread-late' });

		await expect(acquisition).resolves.toBe('thread-late');
		expect(support.conversation.threadId).toBeNull();
	});

	it('increments generation for distinct null compose sessions', () => {
		const support = new SupportContext();

		support.startNewThread();
		const firstGeneration = support.conversation.threadGeneration;
		support.goBack();
		support.startNewThread();

		expect(support.conversation.threadId).toBeNull();
		expect(support.conversation.threadGeneration).toBe(firstGeneration + 1);
		expect(support.conversation.isNewConversation).toBe(true);
	});

	it('keeps a failed send outcome when a new conversation starts after the failure', async () => {
		const defect = new Error('warm thread unavailable');
		const mutation = vi
			.fn()
			.mockRejectedValueOnce(defect)
			.mockResolvedValueOnce({ threadId: 'thread-next' });
		const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const support = new SupportContext();
		support.conversation.setClient(clientWith(mutation));
		support.conversation.beginNewConversation();
		support.navigation.startNewThread();

		const send = support.conversation.sendMessage(clientWith(mutation), 'hello');
		const failed = expect(send).rejects.toBe(defect);
		await new Promise((resolve) => setTimeout(resolve, 0));
		support.startNewThread();
		await failed;
		await vi.waitFor(() => expect(support.conversation.threadId).toBe('thread-next'));

		expect(support.conversation.error).toBe('send_failed');
		expect(support.conversation.isSending).toBe(false);
		expect(errorSpy).toHaveBeenCalledExactlyOnceWith('[SupportConversation.sendMessage] Failed');
		expect(mutation).toHaveBeenCalledTimes(2);
		errorSpy.mockRestore();
	});
});
