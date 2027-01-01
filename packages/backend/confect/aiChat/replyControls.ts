import type { MessageDoc } from '@convex-dev/agent/validators';
import { components } from '../../convex/_generated/api';
import type { MutationCtx } from '../../convex/_generated/server';
import { AI_CHAT_GENERATION_FAILED_NOTICE, AI_CHAT_STOPPED_NOTICE } from '../constants';
import { aiChatAgent } from './agent';
import { closeReply, hasAnswerSince, openRepliesOf } from './openReplies';
import { noticeOf, saveTerminalNotice } from './terminalNotice';

const NEWEST_ROWS = 30;
const RETRYABLE_NOTICES: unknown[] = [AI_CHAT_GENERATION_FAILED_NOTICE, AI_CHAT_STOPPED_NOTICE];

export async function stopRunningReply(ctx: MutationCtx, threadId: string) {
	const newestFirst = (await openRepliesOf(ctx, threadId)).reverse();
	for (const { _id, _creationTime, userId, turn } of newestFirst) {
		if (!turn || (await hasAnswerSince(ctx, turn, Math.floor(_creationTime)))) continue;
		await closeReply(ctx, _id);
		await saveTerminalNotice(
			ctx,
			{ ...turn, userId },
			{ content: 'You stopped this reply.', notice: AI_CHAT_STOPPED_NOTICE }
		);
		return;
	}
}

export async function findRetryablePrompt(ctx: MutationCtx, threadId: string) {
	const { page } = await ctx.runQuery(components.agent.messages.listMessagesByThreadId, {
		threadId,
		order: 'desc',
		paginationOpts: { numItems: NEWEST_ROWS, cursor: null }
	});
	const turn = page.filter((row) => row.order === page[0]?.order);
	if (!turn.some((row) => RETRYABLE_NOTICES.includes(noticeOf(row)))) return undefined;
	return turn.find((row) => row.message?.role === 'user');
}

/**
 * Moves the prompt to a turn of its own. The action of the replaced turn can
 * outlive it by a minute and only ever addresses the turn it started with.
 */
export async function moveToNewTurn(ctx: MutationCtx, prompt: MessageDoc) {
	const { threadId, message, fileIds, order } = prompt;
	if (!message) throw new Error('A prompt without a message cannot be retried');
	const saved = await aiChatAgent.saveMessage(ctx, {
		threadId,
		message,
		metadata: { fileIds },
		skipEmbeddings: true
	});
	for (const { _id, turn } of await openRepliesOf(ctx, threadId)) {
		if (turn?.promptMessageId === prompt._id) await closeReply(ctx, _id);
	}
	await ctx.runMutation(components.agent.messages.deleteByOrder, {
		threadId,
		startOrder: order,
		endOrder: order + 1
	});
	return saved;
}
