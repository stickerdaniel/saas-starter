import * as Duration from 'effect/Duration';
import type { Doc } from '../../convex/_generated/dataModel';
import type { MutationCtx } from '../../convex/_generated/server';
import { readTurnRows } from '../replyTurns';

type Thread = Doc<'aiChatThreads'>;
type OpenReply = NonNullable<Thread['openReplies']>[number];
type Turn = { threadId: string; promptMessageId: string };

export const REPLY_CHECK_DELAY = Duration.seconds(30);
export const REPLY_CHECKS = 36;

const findThread = (ctx: MutationCtx, threadId: string) =>
	ctx.db
		.query('aiChatThreads')
		.withIndex('by_thread', (q) => q.eq('threadId', threadId))
		.first();

export async function openReply(
	ctx: MutationCtx,
	thread: Thread,
	{ jobId, promptMessageId }: Omit<OpenReply, 'usageCounted'>
) {
	await ctx.db.patch('aiChatThreads', thread._id, {
		openReplies: [...(thread.openReplies ?? []), { jobId, promptMessageId, usageCounted: false }]
	});
}

export async function markCharged(ctx: MutationCtx, turn: Turn) {
	const thread = await findThread(ctx, turn.threadId);
	if (!thread?.openReplies) return;
	await ctx.db.patch('aiChatThreads', thread._id, {
		openReplies: thread.openReplies.map((reply) =>
			reply.promptMessageId === turn.promptMessageId ? { ...reply, usageCounted: true } : reply
		)
	});
}

export async function closeReply(
	ctx: MutationCtx,
	turn: Turn
): Promise<(OpenReply & { userId: string }) | undefined> {
	const thread = await findThread(ctx, turn.threadId);
	const closed = thread?.openReplies?.find(
		(reply) => reply.promptMessageId === turn.promptMessageId
	);
	if (!thread || !closed) return undefined;
	await ctx.db.patch('aiChatThreads', thread._id, {
		openReplies: thread.openReplies?.filter((reply) => reply !== closed)
	});
	return { ...closed, userId: thread.userId };
}

export async function hasAnswer(ctx: MutationCtx, turn: Turn) {
	const [latest] = await readTurnRows(ctx, turn);
	return (
		latest?.status === 'success' &&
		latest.message?.role === 'assistant' &&
		!latest.tool &&
		Boolean(latest.text?.trim())
	);
}
