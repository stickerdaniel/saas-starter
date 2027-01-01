import {
	listMessages,
	syncStreams,
	toUIMessages,
	type SyncStreamsReturnValue,
	type UIMessage
} from '@convex-dev/agent';
import type { MessageDoc, StreamMessage } from '@convex-dev/agent/validators';
import { components } from '../../convex/_generated/api';
import type { QueryCtx } from '../../convex/_generated/server';
import { noticeOf } from '../aiChat/terminalNotice';
import { AI_CHAT_STOPPED_NOTICE } from '../constants';
import { readTurnRows } from '../replyTurns';
import {
	combineStreamingUIMessages,
	deriveUIMessagesFromDeltas
} from '../../shared/chat/core/stream-materialization';
import type { ChatMessage, MessagesQueryResponse } from '../../shared/chat/core/types';
import {
	redactMessageDocToolErrors,
	redactStreamDeltas,
	redactStreamMessages,
	redactUIMessageToolErrors
} from '../../shared/chat/core/tool-error-redaction';

type MessagePaginationArgs = {
	numItems: number;
	cursor: string | null;
};

type MessageStreamArgs =
	| {
			kind: 'list';
			startOrder?: number;
	  }
	| {
			kind: 'deltas';
			cursors: Array<{
				streamId: string;
				cursor: number;
			}>;
	  };

/**
 * One page of a thread for the support widget, the admin transcript, and the
 * AI chat.
 *
 * `hideFailedTextlessAssistant` is the support visitor's option. An agent step
 * that failed before it wrote any text leaves an assistant row holding only its
 * reasoning; the widget would render that reasoning, and the row would merge
 * into the retry's reply on the same order. The admin transcript keeps the row
 * as the evidence of what failed.
 *
 * The rows are dropped from the page the cursor was built over, so a page can
 * hold fewer items than requested and the widget's first page shows that many
 * fewer older messages. Accepted because a turn leaves such a row only when a
 * model step fails mid-stream.
 */
export async function listMessagesForThread(
	ctx: QueryCtx,
	args: {
		threadId: string;
		paginationOpts: MessagePaginationArgs;
		streamArgs?: MessageStreamArgs;
		hideFailedTextlessAssistant?: boolean;
	}
): Promise<MessagesQueryResponse> {
	const rawPaginated = await listMessages(ctx, components.agent, {
		threadId: args.threadId,
		paginationOpts: args.paginationOpts
	});
	const rawPage = args.hideFailedTextlessAssistant
		? rawPaginated.page.filter((doc) => !isFailedTextlessAssistant(doc))
		: rawPaginated.page;
	const stopped = stoppedReplies([...rawPage, ...(await cutOffTurn(ctx, rawPaginated))]);
	const redactedMessages = rawPage
		.filter((doc) => !stopped.hides(doc))
		.map(redactMessageDocToolErrors);
	const paginated = { ...rawPaginated, page: toUIMessages(redactedMessages) };

	const metadataMap = new Map<string, Record<string, unknown>>();
	for (const rawMessage of redactedMessages) {
		if (rawMessage.provider || rawMessage.providerMetadata) {
			metadataMap.set(rawMessage._id, {
				provider: rawMessage.provider,
				providerMetadata: rawMessage.providerMetadata
			});
		}
	}

	const enrichedPage = paginated.page.map((message) =>
		redactUIMessageToolErrors({
			...message,
			...(stopped.isNotice(message.id) ? { text: '', parts: [] } : {}),
			metadata: stopped.metadataOf(message) ?? metadataMap.get(message.id)
		})
	);

	const streamArgs =
		args.streamArgs?.kind === 'list'
			? {
					kind: 'list' as const,
					startOrder: args.streamArgs.startOrder ?? 0
				}
			: (args.streamArgs ?? { kind: 'list' as const, startOrder: 0 });

	const syncedStreams = await syncStreams(ctx, components.agent, {
		threadId: args.threadId,
		streamArgs,
		includeStatuses: ['streaming', 'finished', 'aborted']
	});
	const streams: SyncStreamsReturnValue =
		syncedStreams?.kind === 'deltas'
			? { ...syncedStreams, deltas: redactStreamDeltas(syncedStreams.deltas) }
			: syncedStreams && {
					...syncedStreams,
					messages: redactStreamMessages(syncedStreams.messages)
				};

	if (streams?.kind !== 'list' || args.paginationOpts.numItems === 0) {
		return { ...paginated, page: enrichedPage, streams };
	}

	// Only materialize ACTIVE streams over the historical page. Once a stream
	// is finished/aborted, the persisted MessageDoc rows are authoritative
	// (toUIMessages already sets state='output-available' for completed tool
	// calls). Materializing finished streams was clobbering that with the
	// in-flight stream snapshot, leaving renderUI stuck at input-streaming
	// even though the result was saved.
	const activeStreamMessages = (streams.messages ?? []).filter(
		(streamMessage) =>
			streamMessage.status === 'streaming' || stopped.awaitsTextOf(streamMessage.order)
	);
	const materializedPage =
		activeStreamMessages.length === 0
			? enrichedPage
			: await mergeRecentStreamsIntoPage(ctx, {
					threadId: args.threadId,
					page: enrichedPage,
					streamMessages: activeStreamMessages
				});

	const liveStreams = {
		kind: 'list' as const,
		messages: activeStreamMessages
	};

	return { ...paginated, page: materializedPage, streams: liveStreams };
}

const isStopNotice = (row: MessageDoc) => noticeOf(row) === AI_CHAT_STOPPED_NOTICE;

/** The rows of the turn a page ends in, unless it ends with the prompt of that turn. */
async function cutOffTurn(
	ctx: QueryCtx,
	{ page, isDone }: { page: MessageDoc[]; isDone: boolean }
): Promise<MessageDoc[]> {
	const oldest = page.at(-1);
	if (isDone || !oldest || oldest.message?.role === 'user') return [];
	return readTurnRows(ctx, { threadId: oldest.threadId, promptMessageId: oldest._id });
}

/**
 * A stopped reply is stored as two rows: the failed row with the text written
 * until the stop, which the Agent component fills shortly after it, and the
 * notice. The page shows them as one message with the notice's metadata. A
 * reply without a row of its own shows as the notice, emptied of its text.
 * A tool that was still running adds its result after the notice; it stays out.
 */
function stoppedReplies(rows: MessageDoc[]) {
	const noticeRows = rows.filter(isStopNotice);
	const noticeIds = new Set(noticeRows.map((row) => row._id));
	const notices = new Map(noticeRows.map((row) => [row.order, row]));
	const isLate = ({ order, stepOrder }: MessageDoc) =>
		stepOrder > (notices.get(order)?.stepOrder ?? Infinity);
	const replies = rows.filter(
		(row) =>
			notices.has(row.order) &&
			row.message?.role === 'assistant' &&
			!noticeIds.has(row._id) &&
			!isLate(row)
	);
	const replied = new Set(replies.map((row) => row.order));
	const unfilled = new Set(
		replies.filter((row) => row.status === 'pending').map((row) => row.order)
	);
	return {
		isNotice: (id: string) => noticeIds.has(id),
		hides: (row: MessageDoc) => isLate(row) || (noticeIds.has(row._id) && replied.has(row.order)),
		metadataOf: ({ role, order }: Pick<ChatMessage, 'role' | 'order'>) => {
			const notice = role === 'assistant' ? notices.get(order) : undefined;
			return notice && { provider: notice.provider, providerMetadata: notice.providerMetadata };
		},
		awaitsTextOf: (order: number) => unfilled.has(order)
	};
}

function isFailedTextlessAssistant(doc: MessageDoc): boolean {
	return doc.status === 'failed' && doc.message?.role === 'assistant' && !doc.text?.trim();
}

async function mergeRecentStreamsIntoPage(
	ctx: QueryCtx,
	args: {
		threadId: string;
		page: ChatMessage[];
		streamMessages: StreamMessage[];
	}
): Promise<ChatMessage[]> {
	if (args.streamMessages.length === 0) {
		return args.page;
	}

	// The component caps a cursor's page at 100 deltas per stream, so this
	// materializes only the start of a long stream. The client overlay advances
	// its cursors and supersedes it; reading every delta here would rerun an
	// ever-growing read on each delta insert.
	const deltas = redactStreamDeltas(
		await ctx.runQuery(components.agent.streams.listDeltas, {
			threadId: args.threadId,
			cursors: args.streamMessages.map((streamMessage) => ({
				streamId: streamMessage.streamId,
				cursor: 0
			}))
		})
	);

	const materializedStreams = combineStreamingUIMessages(
		await deriveUIMessagesFromDeltas(args.threadId, args.streamMessages, deltas)
	).map(redactUIMessageToolErrors);
	return mergeMaterializedStreamsIntoPage(args.page, materializedStreams);
}

export function mergeMaterializedStreamsIntoPage(
	page: ChatMessage[],
	materializedStreams: UIMessage[]
): ChatMessage[] {
	const streamedByOrder = new Map(materializedStreams.map((message) => [message.order, message]));

	return page.map((message) => {
		if (message.role !== 'assistant') {
			return message;
		}

		const materialized = streamedByOrder.get(message.order);
		if (!materialized) {
			return message;
		}

		return mergeAssistantMessage(message, materialized);
	});
}

export function mergeAssistantMessage(message: ChatMessage, materialized: UIMessage): ChatMessage {
	return {
		...message,
		status: materialized.status,
		text: materialized.text,
		parts: materialized.parts,
		agentName: materialized.agentName ?? message.agentName
	};
}
