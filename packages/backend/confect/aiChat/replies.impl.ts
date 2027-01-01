import { FunctionImpl, GroupImpl } from '../_generated/server';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import refs from '../_generated/refs';
import { MutationCtx, Scheduler } from '../_generated/services';
import { refundUsage } from '../autumn';
import { AI_CHAT_GENERATION_FAILED_NOTICE } from '../constants';
import { watchReplyJob } from '../replyTurns';
import { closeReply, hasAnswer, markCharged, REPLY_CHECK_DELAY } from './openReplies';
import replies from './replies.spec';
import type { ReplyTurnSchema } from './schemas';
import { saveTerminalNotice } from './terminalNotice';

const tellFailure = (turn: typeof ReplyTurnSchema.Type) =>
	Effect.gen(function* () {
		const ctx = yield* MutationCtx;
		const closed = yield* Effect.promise(() => closeReply(ctx, turn));
		if (yield* Effect.promise(() => hasAnswer(ctx, turn))) return;
		yield* Effect.promise(() =>
			saveTerminalNotice(
				ctx,
				{ ...turn, userId: closed?.userId },
				{
					content: "This reply couldn't be generated.",
					notice: AI_CHAT_GENERATION_FAILED_NOTICE
				}
			)
		);
		if (!closed?.usageCounted) return;
		yield* (yield* Scheduler).runAfter(Duration.zero, refs.internal.aiChat.replies.refund, {
			userId: closed.userId
		});
	});

export default GroupImpl.make(replies).pipe(
	Layer.provide([
		FunctionImpl.make(replies, 'check', (args) =>
			Effect.gen(function* () {
				const turn = { threadId: args.threadId, promptMessageId: args.promptMessageId };
				yield* watchReplyJob(args, {
					running: (checksLeft) =>
						Effect.gen(function* () {
							yield* (yield* Scheduler).runAfter(
								REPLY_CHECK_DELAY,
								refs.internal.aiChat.replies.check,
								{ ...args, checksLeft }
							);
						}),
					succeeded: MutationCtx.use((ctx) => Effect.promise(() => closeReply(ctx, turn))),
					lost: (state) =>
						Effect.gen(function* () {
							yield* tellFailure(turn);
							yield* Effect.logWarning({ code: 'ai_chat_reply_lost', ...turn, state });
						})
				});
				return null;
			})
		),
		FunctionImpl.make(replies, 'recordCharge', (turn) =>
			Effect.gen(function* () {
				const ctx = yield* MutationCtx;
				yield* Effect.promise(() => markCharged(ctx, turn));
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
		FunctionImpl.make(replies, 'tellFailure', (turn) =>
			Effect.gen(function* () {
				yield* tellFailure(turn);
				return null;
			})
		)
	]),
	GroupImpl.finalize
);
