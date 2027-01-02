import type { UIMessage } from '@convex-dev/agent';
import type { StreamDelta, StreamMessage } from '@convex-dev/agent/validators';
import type {
	ChatMessage,
	DisplayMessage,
	MessagesQueryResponse
} from '@repo/backend/shared/chat/core/types.ts';
import { extractReasoning, normalizeMessage } from '../core/message-extraction.js';
import { normalizeMessageMetadata } from '../core/provider-metadata.js';
import {
	combineStreamingUIMessages,
	deriveUIMessagesFromDeltas
} from '@repo/backend/shared/chat/core/stream-materialization.ts';
import {
	dedupeDisplayMessagesForRender,
	transformToDisplayMessage,
	type TransformContext
} from '../core/display-message-processor.js';
import type { AwaitedTurn, StreamCachePort } from '../core/chat-session-port.svelte.ts';

export type { MessagesQueryResponse } from '@repo/backend/shared/chat/core/types.ts';

export function getNormalizedMessages(
	messagesData: MessagesQueryResponse | undefined
): ChatMessage[] {
	return (messagesData?.page ?? []).map((message) => normalizeMessage(message));
}

export function getListStreamMessages(
	messagesData: MessagesQueryResponse | undefined
): StreamMessage[] {
	return messagesData?.streams?.kind === 'list' ? (messagesData.streams.messages ?? []) : [];
}

export function getStreamDeltas(messagesData: MessagesQueryResponse | undefined): StreamDelta[] {
	return messagesData?.streams?.kind === 'deltas' ? messagesData.streams.deltas : [];
}

export function getActiveStreamIds(streamMessages: StreamMessage[]): string[] {
	return streamMessages
		.filter(
			(streamMessage) =>
				streamMessage.status === 'streaming' ||
				streamMessage.status === 'finished' ||
				streamMessage.status === 'aborted'
		)
		.map((streamMessage) => streamMessage.streamId);
}

export async function decodeStreamingUIMessages(
	threadId: string,
	streamMessages: StreamMessage[],
	allDeltas: StreamDelta[]
): Promise<UIMessage[]> {
	const decodedMessages = await deriveUIMessagesFromDeltas(threadId, streamMessages, allDeltas);
	return combineStreamingUIMessages(decodedMessages);
}

/** Streaming UI messages decoded asynchronously for one thread. */
export type ThreadStreamingUIMessages = {
	threadId: string;
	messages: UIMessage[];
};

/**
 * Decoded messages outlive a thread switch until the next decode settles, and
 * message orders restart in every thread, so only the current thread's
 * messages may reach rendering and the stream cache.
 */
export function selectThreadStreamingUIMessages(
	decoded: ThreadStreamingUIMessages | null,
	threadId: string | null
): UIMessage[] {
	return decoded !== null && decoded.threadId === threadId ? decoded.messages : [];
}

export function buildTransformContext(args: {
	streamingUIMessages: UIMessage[];
	streamCache: StreamCachePort;
}): TransformContext {
	const streamMessageMap = new Map<number, UIMessage>();

	args.streamingUIMessages.forEach((uiMessage) => {
		streamMessageMap.set(uiMessage.order, uiMessage);
		const reasoning = extractReasoning(uiMessage.parts);
		if (reasoning) {
			args.streamCache.updateReasoningCache(uiMessage.order, reasoning);
		}
	});

	return {
		streamMessageMap,
		streamCache: args.streamCache
	};
}

export function buildDisplayMessages(args: {
	allMessages: ChatMessage[];
	streamingUIMessages: UIMessage[];
	streamCache: StreamCachePort;
}): DisplayMessage[] {
	const context = buildTransformContext({
		streamingUIMessages: args.streamingUIMessages,
		streamCache: args.streamCache
	});

	const assistantOrders = new Set(
		args.allMessages
			.filter((message) => message.role === 'assistant')
			.map((message) => message.order)
	);

	const streamOnlyMessages = args.streamingUIMessages
		.filter((uiMessage) => !assistantOrders.has(uiMessage.order))
		.map((uiMessage) => createStreamOnlyChatMessage(uiMessage));

	return [...args.allMessages, ...streamOnlyMessages]
		.sort((a, b) => {
			if (a.order !== b.order) return a.order - b.order;
			return a._creationTime - b._creationTime;
		})
		.map((message) => transformToDisplayMessage(message, context));
}

function createStreamOnlyChatMessage(uiMessage: UIMessage): ChatMessage {
	return {
		id: uiMessage.id,
		_creationTime: uiMessage._creationTime,
		key: uiMessage.key,
		role: 'assistant',
		status: uiMessage.status,
		order: uiMessage.order,
		stepOrder: uiMessage.stepOrder,
		text: uiMessage.text,
		parts: uiMessage.parts,
		agentName: uiMessage.agentName,
		metadata: normalizeMessageMetadata(uiMessage.metadata)
	};
}

export function dedupeChatDisplayMessages(messages: DisplayMessage[]): DisplayMessage[] {
	return dedupeDisplayMessagesForRender(messages);
}

export type ChatRow = { readonly key: string; readonly message: DisplayMessage };

export function toChatRows(messages: DisplayMessage[], isAwaitingReply: boolean): ChatRow[] {
	const prompt = messages.at(-1);
	const shown =
		isAwaitingReply && prompt?.role === 'user' ? [...messages, awaitedReplyTo(prompt)] : messages;
	const answeredOrders = new Set<number>();
	return shown.map((message) => {
		if (message.role !== 'assistant' || answeredOrders.has(message.order)) {
			return { key: message.id, message };
		}
		answeredOrders.add(message.order);
		return { key: `reply-${message.order}`, message };
	});
}

function awaitedReplyTo(prompt: DisplayMessage): DisplayMessage {
	return {
		id: 'awaited-reply',
		_creationTime: prompt._creationTime,
		role: 'assistant',
		status: 'pending',
		order: prompt.order,
		displayText: '',
		displayReasoning: '',
		isStreaming: false,
		hasReasoningStream: false
	};
}

export function hasStreamingAssistantMessage(messages: DisplayMessage[]): boolean {
	return messages.some(
		(message) =>
			message.role === 'assistant' &&
			(message.status === 'pending' || message.status === 'streaming')
	);
}

/**
 * Whether the response a send waits on is visible in the rendered thread.
 *
 * An accepted prompt's reply, its stream-only message and its terminal notice
 * all carry the prompt's order, so only an assistant message at that order
 * settles it, and an older turn still answering does not. The prompt itself
 * need not be on the loaded page. Once every loaded message is newer than the
 * turn, the turn has left the page and its saved response cannot appear there,
 * so the wait ends too; this happens when a client misses the response and
 * other devices continue the thread. A later stream for the turn still shows
 * and keeps the chat busy through the streaming state. A turn without an order
 * settles on any live assistant message or a trailing assistant reply.
 */
export function hasAwaitedResponseStarted(messages: DisplayMessage[], turn: AwaitedTurn): boolean {
	switch (turn.kind) {
		case 'unaccepted':
			return false;
		case 'accepted':
			return (
				messages.some((message) => message.role === 'assistant' && message.order === turn.order) ||
				(messages.length > 0 && messages.every((message) => message.order > turn.order))
			);
		case 'unordered':
			return (
				hasStreamingAssistantMessage(messages) ||
				messages[messages.length - 1]?.role === 'assistant'
			);
	}
}
