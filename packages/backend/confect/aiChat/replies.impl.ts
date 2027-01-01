import { FunctionImpl, GroupImpl } from '../_generated/server';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import refs from '../_generated/refs';
import { MutationCtx, QueryCtx, Scheduler } from '../_generated/services';
import { refundUsage } from '../autumn';
import { AI_CHAT_GENERATION_FAILED_NOTICE } from '../constants';
import { watchReplyJob } from '../replyTurns';
import { closeReply, hasAnswerSince, markCharged, REPLY_CHECK_DELAY } from './openReplies';
import replies from './replies.spec';
import type { ReplyFailureArgsSchema } from './schemas';
import { saveTerminalNotice } from './terminalNotice';

/** Settles an attempt as failed. False means it was settled or answered before. */
const tellFailure = ({ replyId, ...turn }: typeof ReplyFailureArgsSchema.Type) =>
	Effect.gen(function* () {
		const ctx = yield* MutationCtx;
		const reply = replyId ? yield* Effect.promise(() => closeReply(ctx, replyId)) : undefined;
		if (reply === null) return false;
		const openedAt = Math.floor(reply?._creationTime ?? 0);
		if (yield* Effect.promise(() => hasAnswerSince(ctx, turn, openedAt))) return false;
		yield* Effect.promise(() =>
			saveTerminalNotice(
				ctx,
				{ ...turn, userId: reply?.userId },
				{
					content: "This reply couldn't be generated.",
					notice: AI_CHAT_GENERATION_FAILED_NOTICE
				}
			)
		);
		if (reply?.usageCounted) {
			yield* (yield* Scheduler).runAfter(Duration.zero, refs.internal.aiChat.replies.refund, {
				userId: reply.userId
			});
		}
		return true;
	});

export default GroupImpl.make(replies).pipe(
	Layer.provide([
		FunctionImpl.make(replies, 'check', (args) =>
			Effect.gen(function* () {
				const { threadId, promptMessageId, replyId } = args;
				const turn = { threadId, promptMessageId };
				yield* watchReplyJob(args, {
					running: (checksLeft) =>
						Effect.gen(function* () {
							yield* (yield* Scheduler).runAfter(
								REPLY_CHECK_DELAY,
								refs.internal.aiChat.replies.check,
								{ ...args, checksLeft }
							);
						}),
					succeeded: MutationCtx.use((ctx) => Effect.promise(() => closeReply(ctx, replyId))),
					lost: (state) =>
						Effect.gen(function* () {
							if (!(yield* tellFailure({ ...turn, replyId }))) return;
							yield* Effect.logWarning({ code: 'ai_chat_reply_lost', ...turn, state });
						})
				});
				return null;
			})
		),
		FunctionImpl.make(replies, 'isOpen', ({ replyId }) =>
			Effect.gen(function* () {
				const ctx = yield* QueryCtx;
				return (yield* Effect.promise(() => ctx.db.get('aiChatOpenReplies', replyId))) !== null;
			})
		),
		FunctionImpl.make(replies, 'recordCharge', ({ replyId }) =>
			Effect.gen(function* () {
				const ctx = yield* MutationCtx;
				yield* Effect.promise(() => markCharged(ctx, replyId));
				return null;
			})
		),
		FunctionImpl.make(replies, 'refund', ({ userId }) =>
			Effect.gen(function* () {
				yield* Effect.promise(() =>
					refundUsage({ customerId: userId, featureId: 'ai_chat_messages' })
				);
				return null;
			})
		),
		FunctionImpl.make(replies, 'tellFailure', (args) =>
			Effect.gen(function* () {
				yield* tellFailure(args);
				return null;
			})
		)
	]),
	GroupImpl.finalize
);
