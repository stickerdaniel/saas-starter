// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components, internal } from '../../convex/_generated/api';
import schema from '../../convex/schema';
import { SAFE_TOOL_ERROR_MESSAGE } from '../../shared/chat/core/tool-error-redaction';
import { preloadComponent } from '../convexComponents.fixtures';
import { convexModules } from '../convexTest.modules';
import { signInAs } from '../sessions.fixtures';

const agentComponent = await preloadComponent.agent();
const rateLimiterComponent = await preloadComponent.rateLimiter();
const betterAuthComponent = await preloadComponent.betterAuth();

const PROVIDER_TEXT = 'PRIVATE_PROVIDER_DIAGNOSTIC';
const STREAM_STATUSES = ['streaming', 'finished', 'aborted'] as const;

const chunk = (delta: object, finishReason: string | null = null, extra: object = {}) => ({
	id: 'gen-1',
	object: 'chat.completion.chunk',
	created: 1,
	model: 'test/model',
	choices: [{ index: 0, delta, finish_reason: finishReason }],
	...extra
});

const completion = (...chunks: object[]) =>
	new Response(
		[...chunks.map((value) => JSON.stringify(value)), '[DONE]']
			.map((data) => `data: ${data}\n\n`)
			.join(''),
		{ headers: { 'content-type': 'text/event-stream' } }
	);

const answer = (text: string) =>
	completion(chunk({ role: 'assistant', content: text }), chunk({ content: '' }, 'stop'));

const providerError = { code: 400, message: PROVIDER_TEXT, metadata: { raw: PROVIDER_TEXT } };
const refusedRequest = () => Response.json({ error: providerError }, { status: 400 });
const brokenStream = () =>
	completion(
		chunk({ role: 'assistant', content: 'Partial. ' }),
		chunk({ content: '' }, 'error', { error: providerError })
	);

let modelAnswers: Array<() => Response> = [];
let modelCalls = 0;

function harness() {
	const t = convexTest(schema, convexModules);
	agentComponent.register(t);
	rateLimiterComponent.register(t);
	betterAuthComponent.register(t);
	return t;
}
type Harness = ReturnType<typeof harness>;

async function savePrompt(t: Harness, threadId: string, userId: string) {
	const {
		messages: [prompt]
	} = await t.mutation(components.agent.messages.addMessages, {
		threadId,
		userId,
		messages: [{ message: { role: 'user', content: 'Hi' } }]
	});
	return prompt!._id;
}

async function supportConversation(t: Harness) {
	const { userId, caller } = await signInAs(t, 'visitor');
	const { threadId } = await caller.mutation(api.support.threads.createThread, {});
	return {
		threadId,
		async turn() {
			const promptMessageId = await savePrompt(t, threadId, userId);
			await t.action(internal.support.messages.createAIResponse, {
				threadId,
				promptMessageId,
				userId
			});
		},
		list: (numItems: number) =>
			caller.query(api.support.messages.listMessages, {
				threadId,
				paginationOpts: { numItems, cursor: null },
				streamArgs: { kind: 'list', startOrder: 0 }
			})
	};
}

async function aiChatConversation(t: Harness) {
	const { userId, caller } = await signInAs(t, 'account');
	const { _id: threadId } = await t.mutation(components.agent.threads.createThread, { userId });
	await t.run((ctx) =>
		ctx.db.insert('aiChatThreads', { threadId, userId, createdAt: Date.now(), isWarm: false })
	);
	return {
		threadId,
		async turn() {
			const promptMessageId = await savePrompt(t, threadId, userId);
			await t
				.action(internal.aiChat.messages.createAIResponse, { threadId, promptMessageId, userId })
				.catch(() => undefined);
		},
		list: (numItems: number) =>
			caller.query(api.aiChat.messages.listMessages, {
				threadId,
				paginationOpts: { numItems, cursor: null },
				streamArgs: { kind: 'list', startOrder: 0 }
			})
	};
}

async function stored(t: Harness, threadId: string) {
	const { page } = await t.query(components.agent.messages.listMessagesByThreadId, {
		threadId,
		order: 'asc',
		paginationOpts: { numItems: 100, cursor: null }
	});
	const streams = await t.query(components.agent.streams.list, {
		threadId,
		statuses: [...STREAM_STATUSES]
	});
	const deltas = await t.query(components.agent.streams.listDeltas, {
		threadId,
		cursors: streams.map(({ streamId }) => ({ streamId, cursor: 0 }))
	});
	return { page, streams, deltas };
}

beforeEach(() => {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	vi.stubEnv('AUTUMN_SECRET_KEY', 'am_sk_test_model_replies');
	vi.stubEnv('OPENROUTER_API_KEY', 'sk-or-test-model-replies');
	modelAnswers = [];
	modelCalls = 0;
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.startsWith('https://openrouter.ai/')) {
				const next = modelAnswers[Math.min(modelCalls, modelAnswers.length - 1)];
				modelCalls += 1;
				if (!next) throw new Error('No model answer');
				return next();
			}
			if (url.endsWith('/check')) return Response.json({ allowed: true });
			return new Response(null, { status: 204 });
		})
	);
	for (const method of ['info', 'log', 'warn', 'error'] as const) {
		vi.spyOn(console, method).mockImplementation(() => {});
	}
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe.each([
	['support', supportConversation],
	['AI chat', aiChatConversation]
])('a provider failure in %s', (_name, open) => {
	it.each([
		['a refused request', refusedRequest],
		['an error inside the stream', brokenStream]
	])('keeps the provider text of %s out of storage and the listing', async (_case, failure) => {
		modelAnswers = [failure];
		const t = harness();
		const conversation = await open(t);

		await conversation.turn();

		expect(modelCalls).toBeGreaterThan(0);
		const { page, streams, deltas } = await stored(t, conversation.threadId);
		expect(streams).toContainEqual(expect.objectContaining({ status: 'aborted' }));
		expect(page).toContainEqual(
			expect.objectContaining({ status: 'failed', error: SAFE_TOOL_ERROR_MESSAGE })
		);
		expect(JSON.stringify({ page, streams, deltas })).not.toContain(PROVIDER_TEXT);
		for (const numItems of [0, 50]) {
			expect(JSON.stringify(await conversation.list(numItems))).not.toContain(PROVIDER_TEXT);
		}
	});
});

describe('a support turn', () => {
	it('asks the model again when its first reply has no text', async () => {
		modelAnswers = [() => answer(''), () => answer('Here is the answer.')];
		const t = harness();
		const conversation = await supportConversation(t);

		await conversation.turn();

		expect(modelCalls).toBe(2);
		expect(JSON.stringify(await conversation.list(50))).toContain('Here is the answer.');
	});

	it('saves the notice of a reply the rate limit refused', async () => {
		const t = harness();
		const conversation = await supportConversation(t);

		await t.mutation(internal.support.messages.createAssistantMessage, {
			threadId: conversation.threadId,
			text: 'Please try again shortly.'
		});

		expect(JSON.stringify(await conversation.list(50))).toContain('Please try again shortly.');
	});
});
