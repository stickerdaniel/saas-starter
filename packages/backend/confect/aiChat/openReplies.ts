import * as Duration from 'effect/Duration';
import { internal } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import type { MutationCtx } from '../../convex/_generated/server';
import { readTurnRows } from '../replyTurns';
import type { AIResponseArgsSchema } from './schemas';

type ReplyId = Id<'aiChatOpenReplies'>;
type Turn = { threadId: string; promptMessageId: string };
export type ScheduleReply = (
	ctx: MutationCtx,
	args: typeof AIResponseArgsSchema.Type
) => Promise<Id<'_scheduled_functions'>>;

export const REPLY_CHECK_DELAY = Duration.seconds(30);
// The checks outlast the longest Convex runtime action (30 minutes), so a reply
// that still runs at the last one has ended from outside.
const REPLY_CHECKS = 62;
const MOST_OPEN_REPLIES = 50;

const scheduleModelReply: ScheduleReply = (ctx, args) =>
	ctx.scheduler.runAfter(0, internal.aiChat.messages.createAIResponse, args);

export async function startReply(
	ctx: MutationCtx,
	turn: Turn,
	userId: string,
	schedule = scheduleModelReply
) {
	const replyId = await ctx.db.insert('aiChatOpenReplies', { userId, usageCounted: false, turn });
	const jobId = await schedule(ctx, { ...turn, userId, replyId });
	await ctx.scheduler.runAfter(
		Duration.toMillis(REPLY_CHECK_DELAY),
		internal.aiChat.replies.check,
		{ ...turn, replyId, jobId, checksLeft: REPLY_CHECKS }
	);
}

export const openRepliesOf = (ctx: MutationCtx, threadId: string) =>
	ctx.db
		.query('aiChatOpenReplies')
		.withIndex('by_thread', (q) => q.eq('turn.threadId', threadId))
		.take(MOST_OPEN_REPLIES);

export async function markCharged(ctx: MutationCtx, replyId: ReplyId) {
	if (await ctx.db.get('aiChatOpenReplies', replyId)) {
		await ctx.db.patch('aiChatOpenReplies', replyId, { usageCounted: true });
	}
}

export async function closeReply(ctx: MutationCtx, replyId: ReplyId) {
	const reply = await ctx.db.get('aiChatOpenReplies', replyId);
	if (reply) await ctx.db.delete('aiChatOpenReplies', replyId);
	return reply;
}

export async function closeRepliesOf(ctx: MutationCtx, threadId: string) {
	for (const { _id } of await openRepliesOf(ctx, threadId)) await closeReply(ctx, _id);
}

export async function hasAnswerSince(ctx: MutationCtx, turn: Turn, openedAt: number) {
	const [latest] = await readTurnRows(ctx, turn);
	return (
		latest !== undefined &&
		latest._creationTime >= openedAt &&
		latest.status === 'success' &&
		latest.message?.role === 'assistant' &&
		!latest.tool &&
		Boolean(latest.text?.trim())
	);
}
