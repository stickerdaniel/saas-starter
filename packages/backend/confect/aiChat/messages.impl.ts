import { FunctionImpl, GroupImpl } from '../_generated/server';
import type { FilePart, UserContent } from 'ai';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { internal } from '../../convex/_generated/api';
import type { Doc } from '../../convex/_generated/dataModel';
import type {
	ActionCtx as ConvexActionCtx,
	MutationCtx as ConvexMutationCtx
} from '../../convex/_generated/server';
import { RateLimited } from '../../shared/effect/errors';
import refs from '../_generated/refs';
import { ActionCtx, MutationCtx, QueryCtx, Scheduler } from '../_generated/services';
import { ensureCaptureStart } from '../admin/journey/capture';
import { recordAiUsage } from '../aiUsage/record.impl';
import { checkAndCountUsage, refundUsage } from '../autumn';
import {
	AI_CHAT_GENERATION_FAILED_NOTICE,
	AI_CHAT_LIMIT_NOTICE,
	MAX_MESSAGE_FILES,
	MAX_MESSAGE_LENGTH
} from '../constants';
import {
	CapabilityConfigurationError,
	requireAiConfiguration,
	requireBillingConfiguration
} from '../env';
import { AiChatRefusal } from '../errorCodecs';
import { getFileMetadataByUrls } from '../files/metadata';
import { requireOwnedFiles } from '../files/owners';
import RequireUserImpl from '../middleware/RequireUser.impl';
import { CurrentUser } from '../middleware/RequireUser.spec';
import { listMessagesForThread } from '../support/messageListing';
import { aiChatAgent } from './agent';
import { AI_CHAT_ERROR_CODES } from './errors';
import messages from './messages.spec';
import { startReply } from './openReplies';
import { ownedAiChatThread } from './ownership';
import { aiChatRateLimiter } from './rateLimit';
import { findRetryablePrompt, moveToNewTurn, stopRunningReply } from './replyControls';
import type { SendMessageArgsSchema } from './schemas';
import { streamReply, wasReplyStopped, type ReplyArgs } from './streamReply';
import { saveTerminalNotice } from './terminalNotice';
import { getAiChatSidebarActivityAt } from './visibility';

const THREAD_PREVIEW_LENGTH = 100;
const UNAVAILABLE_REPLY = {
	content: "This reply couldn't be generated because AI is unavailable.",
	notice: AI_CHAT_GENERATION_FAILED_NOTICE
} as const;

type ThreadRecord = Doc<'aiChatThreads'>;

const limitMessage = (ctx: ConvexMutationCtx, userId: string) =>
	Effect.gen(function* () {
		const status = yield* Effect.promise(() =>
			aiChatRateLimiter.limit(ctx, 'aiChatMessage', { key: userId })
		);
		if (!status.ok) return yield* Effect.fail(new RateLimited({ retryAfter: status.retryAfter }));
	});

async function saveUserMessage(
	ctx: ConvexMutationCtx,
	args: typeof SendMessageArgsSchema.Type,
	fileParts: FilePart[],
	userId: string,
	record: ThreadRecord
) {
	const saved =
		args.fileIds && args.fileIds.length > 0
			? await aiChatAgent.saveMessage(ctx, {
					threadId: args.threadId,
					message: { role: 'user', content: fileContent(args.prompt, fileParts) },
					metadata: { fileIds: args.fileIds },
					skipEmbeddings: true
				})
			: await aiChatAgent.saveMessage(ctx, {
					threadId: args.threadId,
					prompt: args.prompt,
					skipEmbeddings: true
				});

	await ctx.db.insert('aiChatMessageReceipts', { userId });
	await ensureCaptureStart(ctx, 'aiChat');
	await showPromptInSidebar(ctx, record, args.prompt);
	return saved;
}

async function showPromptInSidebar(ctx: ConvexMutationCtx, record: ThreadRecord, prompt: string) {
	const preview = prompt.trim().slice(0, THREAD_PREVIEW_LENGTH);
	const lastMessageAt = Date.now();
	await ctx.db.patch('aiChatThreads', record._id, {
		...(preview ? { lastMessage: preview } : {}),
		lastMessageAt,
		sidebarActivityAt: getAiChatSidebarActivityAt({ ...record, isWarm: false, lastMessageAt })
	});
}

function fileContent(prompt: string, fileParts: FilePart[]) {
	const content: UserContent = [];
	if (prompt.trim()) content.push({ type: 'text', text: prompt });
	content.push(...fileParts);
	return content;
}

function aiReady(check: () => void) {
	try {
		check();
		return true;
	} catch (error) {
		if (!(error instanceof CapabilityConfigurationError)) throw error;
		return false;
	}
}

async function refundCounted(args: ReplyArgs, usageCounted: boolean) {
	if (args.userId && usageCounted) {
		await refundUsage({ customerId: args.userId, featureId: 'ai_chat_messages' });
	}
}

async function admitOutageTurn(ctx: ConvexMutationCtx, userId: string) {
	const budget = await aiChatRateLimiter.check(ctx, 'aiChatOutageBudget');
	if (!budget.ok) return false;
	const allowance = await aiChatRateLimiter.limit(ctx, 'aiChatOutageAllowance', { key: userId });
	if (!allowance.ok) return false;
	await aiChatRateLimiter.limit(ctx, 'aiChatOutageBudget', { throws: true });
	return true;
}

async function settleTurn(
	ctx: ConvexActionCtx,
	args: ReplyArgs,
	notice: Parameters<typeof saveTerminalNotice>[2]
) {
	if (!(await wasReplyStopped(ctx, args))) await saveTerminalNotice(ctx, args, notice);
	return 'settled' as const;
}

async function startTurn(ctx: ConvexActionCtx, args: ReplyArgs): Promise<'settled' | 'generate'> {
	const ready = aiReady(() => {
		requireBillingConfiguration();
		requireAiConfiguration();
	});
	if (!ready) {
		return settleTurn(ctx, args, UNAVAILABLE_REPLY);
	}

	let usageCounted = false;
	if (args.userId) {
		const { userId } = args;
		const outcome = await checkAndCountUsage({ customerId: userId, featureId: 'ai_chat_messages' });
		if (outcome === 'denied') {
			console.warn(`[createAIResponse] AI chat limit reached for user ${userId}`);
			return settleTurn(ctx, args, {
				content: "You've reached your message limit, so this reply couldn't be generated.",
				notice: AI_CHAT_LIMIT_NOTICE
			});
		}
		const admitted =
			outcome === 'counted' ||
			(outcome === 'unavailable' &&
				(await ctx.runMutation(internal.aiChat.messages.admitOutageTurn, { userId })));
		if (!admitted) {
			return settleTurn(ctx, args, UNAVAILABLE_REPLY);
		}
		usageCounted = outcome === 'counted';
	}

	if (!aiReady(requireAiConfiguration)) {
		await refundCounted(args, usageCounted);
		return settleTurn(ctx, args, UNAVAILABLE_REPLY);
	}
	if (usageCounted && args.replyId) {
		await ctx.runMutation(internal.aiChat.replies.recordCharge, { replyId: args.replyId });
	}
	return 'generate';
}

async function reportFailure(
	ctx: ConvexActionCtx,
	{ threadId, promptMessageId, replyId }: ReplyArgs
): Promise<void> {
	await ctx.runMutation(internal.aiChat.replies.tellFailure, {
		threadId,
		promptMessageId,
		replyId
	});
}

async function storeReplyPreview(ctx: ConvexActionCtx, args: ReplyArgs, text: string) {
	const lastMessage = text.trim().slice(0, THREAD_PREVIEW_LENGTH);
	if (!lastMessage) return;
	await ctx.runMutation(internal.aiChat.threads.updateThreadMetadata, {
		threadId: args.threadId,
		lastMessage,
		lastMessageAt: Date.now()
	});
}

export default GroupImpl.make(messages).pipe(
	Layer.provide([
		FunctionImpl.make(messages, 'admitOutageTurn', ({ userId }) =>
			Effect.gen(function* () {
				const ctx = yield* MutationCtx;
				return yield* Effect.promise(() => admitOutageTurn(ctx, userId));
			})
		),
		FunctionImpl.make(messages, 'createAIResponse', (args) =>
			Effect.gen(function* () {
				const ctx = yield* ActionCtx;
				const turn = yield* Effect.promise(() => startTurn(ctx, args));
				if (turn === 'settled') return null;

				const reply = yield* Effect.promise(() => streamReply(ctx, args));
				const usage = { feature: 'ai_chat' as const, userId: args.userId, threadId: args.threadId };
				if (reply.failure) {
					const stopped = yield* Effect.promise(() => wasReplyStopped(ctx, args));
					yield* recordAiUsage({
						...usage,
						status: stopped ? 'partial' : 'error',
						models: reply.models
					});
					if (stopped) return null;
					yield* Effect.promise(() => reportFailure(ctx, args));
					return yield* Effect.die(reply.failure.error);
				}

				yield* recordAiUsage({ ...usage, status: 'ok', models: reply.models });
				yield* Effect.promise(() => storeReplyPreview(ctx, args, reply.text));
				return null;
			})
		),
		FunctionImpl.make(messages, 'getFileMetadataBatch', ({ urls }) =>
			Effect.gen(function* () {
				const ctx = yield* QueryCtx;
				return yield* Effect.promise(() => getFileMetadataByUrls(ctx, urls));
			})
		),
		FunctionImpl.make(messages, 'listMessages', (args) =>
			Effect.gen(function* () {
				const { _id: userId } = yield* CurrentUser;
				const ctx = yield* QueryCtx;
				yield* ownedAiChatThread(ctx, { threadId: args.threadId, userId });
				return yield* Effect.promise(() =>
					listMessagesForThread(ctx, {
						threadId: args.threadId,
						paginationOpts: args.paginationOpts,
						streamArgs: args.streamArgs
					})
				);
			})
		),
		FunctionImpl.make(messages, 'retryReply', ({ threadId }) =>
			Effect.gen(function* () {
				const { _id: userId } = yield* CurrentUser;
				const ctx = yield* MutationCtx;
				const record = yield* ownedAiChatThread(ctx, { threadId, userId });
				const prompt = yield* Effect.promise(() => findRetryablePrompt(ctx, threadId));
				if (!prompt) return null;

				yield* Effect.sync(() => {
					requireBillingConfiguration();
					requireAiConfiguration();
				});
				yield* limitMessage(ctx, userId);
				const saved = yield* Effect.promise(() => moveToNewTurn(ctx, prompt));
				yield* Effect.promise(() => showPromptInSidebar(ctx, record, prompt.text ?? ''));
				yield* Effect.promise(() =>
					startReply(ctx, { threadId, promptMessageId: saved.messageId }, userId)
				);
				return { messageId: saved.messageId, order: saved.message.order };
			})
		),
		FunctionImpl.make(messages, 'sendMessage', (args) =>
			Effect.gen(function* () {
				if (args.prompt.length > MAX_MESSAGE_LENGTH) {
					return yield* Effect.fail(
						new AiChatRefusal({
							refusal: { code: AI_CHAT_ERROR_CODES.messageTooLong, maxLength: MAX_MESSAGE_LENGTH }
						})
					);
				}
				if (args.fileIds && args.fileIds.length > MAX_MESSAGE_FILES) {
					return yield* Effect.fail(
						new AiChatRefusal({
							refusal: { code: AI_CHAT_ERROR_CODES.tooManyFiles, maxFiles: MAX_MESSAGE_FILES }
						})
					);
				}

				const { _id: userId } = yield* CurrentUser;
				const ctx = yield* MutationCtx;
				const record = yield* ownedAiChatThread(ctx, { threadId: args.threadId, userId });

				yield* Effect.sync(() => {
					requireBillingConfiguration();
					requireAiConfiguration();
				});

				const isFirstMessage = record.lastMessageAt === undefined;
				if (record.isWarm) {
					yield* Effect.promise(() =>
						ctx.db.patch('aiChatThreads', record._id, {
							isWarm: false,
							sidebarActivityAt: getAiChatSidebarActivityAt({ ...record, isWarm: false })
						})
					);
				}

				yield* limitMessage(ctx, userId);
				const fileParts = yield* requireOwnedFiles(
					ctx,
					userId,
					args.fileIds ?? [],
					new AiChatRefusal({ refusal: { code: AI_CHAT_ERROR_CODES.attachmentUnavailable } })
				);

				const saved = yield* Effect.promise(() =>
					saveUserMessage(ctx, args, fileParts, userId, record)
				);

				yield* Effect.promise(() =>
					startReply(ctx, { threadId: args.threadId, promptMessageId: saved.messageId }, userId)
				);
				if (isFirstMessage && args.prompt.trim().length > 0) {
					yield* (yield* Scheduler).runAfter(
						Duration.zero,
						refs.internal.aiChat.titles.generateThreadTitle,
						{ threadId: args.threadId, prompt: args.prompt, userId }
					);
				}

				return { messageId: saved.messageId, order: saved.message.order };
			})
		),
		FunctionImpl.make(messages, 'stopReply', ({ threadId }) =>
			Effect.gen(function* () {
				const { _id: userId } = yield* CurrentUser;
				const ctx = yield* MutationCtx;
				yield* ownedAiChatThread(ctx, { threadId, userId });
				yield* Effect.promise(() => stopRunningReply(ctx, threadId));
				return null;
			})
		)
	]),
	Layer.provide(RequireUserImpl),
	GroupImpl.finalize
);
