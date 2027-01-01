import type { LanguageModelV4 } from '@ai-sdk/provider';
import { internal } from '../../convex/_generated/api';
import type { ActionCtx } from '../../convex/_generated/server';
import {
	prepareToolErrorRedactionStep,
	toolErrorRedactionTransform
} from '../../shared/chat/core/tool-error-redaction';
import { makeAgentUsageSink } from '../aiUsage/agentUsage';
import { STREAM_DELTA_OPTIONS } from '../streamDeltas';
import { aiChatAgent } from './agent';
import type { AIResponseArgsSchema } from './schemas';
import { limitModelSilence } from './silenceLimit';

export type ReplyArgs = typeof AIResponseArgsSchema.Type;
type StreamedReply = {
	readonly failure: { readonly error: unknown } | undefined;
	readonly text: string;
	readonly models: ReturnType<ReturnType<typeof makeAgentUsageSink>['collect']>;
};

export async function streamReply(
	ctx: ActionCtx,
	args: ReplyArgs,
	model?: LanguageModelV4
): Promise<StreamedReply> {
	const sink = makeAgentUsageSink();
	const silence = limitModelSilence();
	let streamFailure: { error: unknown } | undefined;
	let failure: { error: unknown } | undefined;
	let text = '';
	try {
		const result = await aiChatAgent.streamText(
			ctx,
			{ threadId: args.threadId, userId: args.userId },
			{
				...silence.callOptions,
				...(model && { model }),
				promptMessageId: args.promptMessageId,
				prepareStep: async (step) => {
					if (await wasReplyStopped(ctx, args)) throw new Error('The reply was stopped');
					return prepareToolErrorRedactionStep(step);
				},
				experimental_transform: [silence.watchParts, toolErrorRedactionTransform],
				onError: ({ error }) => {
					streamFailure ??= { error };
				}
			},
			{
				saveStreamDeltas: STREAM_DELTA_OPTIONS,
				usageHandler: sink.usageHandler
			}
		);
		await result.consumeStream();
		failure = streamFailure;
		if (!failure) text = await result.text;
	} catch (error) {
		failure = { error };
	} finally {
		silence.stop();
	}
	return { failure, text, models: sink.collect() };
}

export async function wasReplyStopped(ctx: ActionCtx, { replyId }: ReplyArgs): Promise<boolean> {
	return !!replyId && !(await ctx.runQuery(internal.aiChat.replies.isOpen, { replyId }));
}
