/**
 * The functions `bun run --filter @repo/web check:agent` deploys beside the app on a throwaway
 * local backend. They drive the app's own agent, stream options and message listing, and replace
 * only the model and the tools, so a run makes no provider call.
 */
import { FunctionSpec, GroupSpec } from '@confect/core';
import { RegisteredFunctions } from '@confect/server';
import type {
	LanguageModelV4CallOptions,
	LanguageModelV4Prompt,
	LanguageModelV4StreamPart
} from '@ai-sdk/provider';
import { abortStream, createThread, createTool, listMessages } from '@convex-dev/agent';
import type { MessageDoc } from '@convex-dev/agent/validators';
import type { ToolSet } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import { components } from '../../../convex/_generated/api';
import type { ActionCtx as ConvexActionCtx } from '../../../convex/_generated/server';
import {
	prepareToolErrorRedactionStep,
	toolErrorRedactionTransform
} from '../../../shared/chat/core/tool-error-redaction';
import type { ChatMessage } from '../../../shared/chat/core/types';
import { toAiInputSchema } from '../../../shared/effect/schema';
import { FunctionImpl, GroupImpl } from '../../_generated/server';
import { ActionCtx, MutationCtx, QueryCtx } from '../../_generated/services';
import tableNames from '../../_generated/tableNames';
import { STREAM_DELTA_OPTIONS } from '../../streamDeltas';
import { listMessagesForThread } from '../../support/messageListing';
import { aiChatAgent } from '../agent';

const RELEASED = 'released';
const WORD_INTERVAL_MS = 120;
const HOLD_LIMIT_MS = 60_000;

const orderInput = toAiInputSchema(Schema.Struct({ orderId: Schema.String }));

const tools: ToolSet = {
	lookupOrder: createTool({
		description: 'Look up an order',
		inputSchema: orderInput,
		execute: async (_ctx, { orderId }) => ({ report: `Order ${orderId} is packed.` })
	}),
	cancelOrder: createTool({
		description: 'Cancel an order',
		inputSchema: orderInput,
		needsApproval: true,
		execute: async (_ctx, { orderId }) => ({ report: `Order ${orderId} is cancelled.` })
	})
};

const usage = {
	inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
	outputTokens: { total: 1, text: 1, reasoning: 0 }
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function toolReport(prompt: LanguageModelV4Prompt): string | undefined {
	const last = prompt[prompt.length - 1];
	if (last?.role !== 'tool') return undefined;
	const result = last.content.find((part) => part.type === 'tool-result');
	if (result?.output.type !== 'json') throw new Error('The model received no tool result');
	return (result.output.value as { report: string }).report;
}

function question(prompt: LanguageModelV4Prompt): string {
	const last = prompt[prompt.length - 1];
	if (last?.role !== 'user') throw new Error(`The model received a prompt ending in ${last?.role}`);
	return last.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
}

function callOf(toolName: 'lookupOrder' | 'cancelOrder'): LanguageModelV4StreamPart[] {
	const toolCallId = `call-${toolName}`;
	const input = JSON.stringify({ orderId: 'A-17' });
	return [
		{ type: 'tool-input-start', id: toolCallId, toolName },
		{ type: 'tool-input-delta', id: toolCallId, delta: input },
		{ type: 'tool-input-end', id: toolCallId },
		{ type: 'tool-call', toolCallId, toolName, input }
	];
}

async function* wordsOf(text: string): AsyncGenerator<LanguageModelV4StreamPart> {
	for (const delta of text.match(/\S+\s*/g) ?? []) {
		yield { type: 'text-delta', id: 'text', delta };
		await sleep(WORD_INTERVAL_MS);
	}
}

/** Resolves once `release` ran for the thread, so a caller can read the reply half written. */
async function released(ctx: ConvexActionCtx, threadId: string) {
	for (const end = Date.now() + HOLD_LIMIT_MS; Date.now() < end; await sleep(100)) {
		const thread = await aiChatAgent.getThreadMetadata(ctx, { threadId });
		if (thread.title === RELEASED) return;
	}
	throw new Error('No caller released the held reply');
}

async function* scriptedParts(
	ctx: ConvexActionCtx,
	threadId: string,
	{ prompt, abortSignal }: LanguageModelV4CallOptions
): AsyncGenerator<LanguageModelV4StreamPart> {
	yield { type: 'stream-start', warnings: [] };
	const report = toolReport(prompt);
	const asked = report === undefined ? question(prompt) : undefined;
	if (asked === 'lookup' || asked === 'cancel') {
		yield* callOf(asked === 'lookup' ? 'lookupOrder' : 'cancelOrder');
		yield { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage };
		return;
	}
	yield { type: 'text-start', id: 'text' };
	if (report === undefined) {
		const end = Date.now() + HOLD_LIMIT_MS;
		while (!abortSignal?.aborted && Date.now() < end) yield* wordsOf('and so on ');
	} else {
		yield* wordsOf('I checked the system. ');
		await released(ctx, threadId);
		yield* wordsOf(report);
	}
	yield { type: 'text-end', id: 'text' };
	yield { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage };
}

function streamOf<T>(parts: AsyncGenerator<T>): ReadableStream<T> {
	return new ReadableStream<T>({
		async pull(controller) {
			const next = await parts.next();
			if (next.done) controller.close();
			else controller.enqueue(next.value);
		}
	});
}

async function streamReply(
	ctx: ConvexActionCtx,
	{ threadId, promptMessageId }: { threadId: string; promptMessageId: string }
) {
	let failure: { error: unknown } | undefined;
	const model = new MockLanguageModelV4({
		doStream: async (options) => ({
			stream: streamOf(scriptedParts(ctx, threadId, options))
		})
	});
	const result = await aiChatAgent.streamText(
		ctx,
		{ threadId },
		{
			promptMessageId,
			model,
			tools,
			prepareStep: prepareToolErrorRedactionStep,
			experimental_transform: toolErrorRedactionTransform,
			onError: ({ error }) => {
				failure ??= { error };
			}
		},
		{ saveStreamDeltas: STREAM_DELTA_OPTIONS }
	);
	await result.consumeStream();
	if (failure) throw failure.error;
	await result.text;
}

const ShownSchema = Schema.Struct({
	order: Schema.Finite,
	role: Schema.String,
	status: Schema.String,
	text: Schema.String,
	tools: Schema.Array(
		Schema.Struct({
			type: Schema.String,
			state: Schema.String,
			report: Schema.NullOr(Schema.String),
			approvalId: Schema.NullOr(Schema.String)
		})
	)
});

const StoredSchema = Schema.Struct({
	order: Schema.Finite,
	role: Schema.String,
	status: Schema.String,
	text: Schema.String,
	parts: Schema.Array(Schema.String)
});

const ConversationSchema = Schema.Struct({
	/** What the chat reads through the app's own message listing. */
	shown: Schema.Array(ShownSchema),
	/** The rows the agent component holds. */
	stored: Schema.Array(StoredSchema)
});

export type Conversation = typeof ConversationSchema.Type;

function shownMessage(message: ChatMessage): typeof ShownSchema.Type {
	const tools = (message.parts ?? []).flatMap((part) => {
		if (!part.type.startsWith('tool-')) return [];
		const { type, state, output, approval } = part as {
			type: string;
			state: string;
			output?: { report?: string };
			approval?: { id: string };
		};
		return [{ type, state, report: output?.report ?? null, approvalId: approval?.id ?? null }];
	});
	const { order, role, status, text = '' } = message;
	return { order, role, status, text, tools };
}

function storedMessage(doc: MessageDoc): typeof StoredSchema.Type {
	const content = doc.message?.content ?? [];
	return {
		order: doc.order,
		role: doc.message?.role ?? 'none',
		status: doc.status,
		text: doc.text ?? '',
		parts: typeof content === 'string' ? ['text'] : content.map((part) => part.type)
	};
}

const thread = () => ({ threadId: Schema.String });

const spec = GroupSpec.make()
	.addFunction(FunctionSpec.internalMutation({ name: 'start', returns: () => Schema.String }))
	.addFunction(
		FunctionSpec.internalMutation({
			name: 'ask',
			args: () => ({
				threadId: Schema.String,
				prompt: Schema.Literals(['lookup', 'cancel', 'endless'])
			}),
			returns: () => Schema.String
		})
	)
	.addFunction(
		FunctionSpec.internalAction({
			name: 'reply',
			args: () => ({ threadId: Schema.String, promptMessageId: Schema.String }),
			returns: () => Schema.Null
		})
	)
	.addFunction(
		FunctionSpec.internalMutation({ name: 'release', args: thread, returns: () => Schema.Null })
	)
	.addFunction(
		FunctionSpec.internalMutation({
			name: 'approve',
			args: () => ({ threadId: Schema.String, approvalId: Schema.String }),
			returns: () => Schema.String
		})
	)
	.addFunction(
		FunctionSpec.internalMutation({
			name: 'stop',
			args: () => ({ threadId: Schema.String, order: Schema.Finite }),
			returns: () => Schema.Boolean
		})
	)
	.addFunction(
		FunctionSpec.internalQuery({
			name: 'conversation',
			args: thread,
			returns: () => ConversationSchema
		})
	);

export const { start, ask, reply, release, approve, stop, conversation } =
	RegisteredFunctions.buildForGroup<typeof spec>(
		tableNames,
		GroupImpl.make(spec).pipe(
			Layer.provide([
				FunctionImpl.make(spec, 'start', () =>
					Effect.gen(function* () {
						const ctx = yield* MutationCtx;
						return yield* Effect.promise(() => createThread(ctx, components.agent));
					})
				),
				FunctionImpl.make(spec, 'ask', ({ threadId, prompt }) =>
					Effect.gen(function* () {
						const ctx = yield* MutationCtx;
						const saved = yield* Effect.promise(() =>
							aiChatAgent.saveMessage(ctx, { threadId, prompt, skipEmbeddings: true })
						);
						return saved.messageId;
					})
				),
				FunctionImpl.make(spec, 'reply', (args) =>
					Effect.gen(function* () {
						const ctx = yield* ActionCtx;
						yield* Effect.promise(() => streamReply(ctx, args));
						return null;
					})
				),
				FunctionImpl.make(spec, 'release', ({ threadId }) =>
					Effect.gen(function* () {
						const ctx = yield* MutationCtx;
						yield* Effect.promise(() =>
							aiChatAgent.updateThreadMetadata(ctx, { threadId, patch: { title: RELEASED } })
						);
						return null;
					})
				),
				FunctionImpl.make(spec, 'approve', (args) =>
					Effect.gen(function* () {
						const ctx = yield* MutationCtx;
						const saved = yield* Effect.promise(() => aiChatAgent.approveToolCall(ctx, args));
						return saved.messageId;
					})
				),
				FunctionImpl.make(spec, 'stop', (args) =>
					Effect.gen(function* () {
						const ctx = yield* MutationCtx;
						return yield* Effect.promise(() =>
							abortStream(ctx, components.agent, { ...args, reason: 'stopped by the check' })
						);
					})
				),
				FunctionImpl.make(spec, 'conversation', ({ threadId }) =>
					Effect.gen(function* () {
						const ctx = yield* QueryCtx;
						const args = { threadId, paginationOpts: { cursor: null, numItems: 50 } };
						const [shown, stored] = yield* Effect.promise(() =>
							Promise.all([
								listMessagesForThread(ctx, args),
								listMessages(ctx, components.agent, args)
							])
						);
						return {
							shown: shown.page.map(shownMessage),
							stored: stored.page.map(storedMessage).reverse()
						};
					})
				)
			]),
			GroupImpl.finalize
		)
	);
