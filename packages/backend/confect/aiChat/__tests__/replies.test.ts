// @vitest-environment node
/// <reference types="vite/client" />
import { AsyncResource } from 'node:async_hooks';
import type { LanguageModelV4StreamPart } from '@ai-sdk/provider';
import { MockLanguageModelV4 } from 'ai/test';
import { convexTest, type TestConvex } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components } from '../../../convex/_generated/api';
import schema from '../../../convex/schema';
import * as agentUsage from '../../aiUsage/agentUsage';
import { AI_CHAT_GENERATION_FAILED_NOTICE } from '../../constants';
import { preloadComponent } from '../../convexComponents.fixtures';
import { convexModules } from '../../convexTest.modules';
import { commitClosure } from '../../account/closure';
import { signInAs } from '../../sessions.fixtures';
import { aiChatAgent } from '../agent';
import { startReply } from '../openReplies';

vi.mock('../../aiUsage/agentUsage', { spy: true });

const SECOND = 1000;
const FAILED = "This reply couldn't be generated.";
const usage = {
	inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
	outputTokens: { total: 1, text: 1, reasoning: 0 }
};

type Script = {
	connects: boolean;
	fails: boolean;
	pieces: number;
	pause: number;
	ends: boolean;
	piece: (index: number) => string;
};
const HEALTHY: Script = {
	connects: true,
	fails: false,
	pieces: 1,
	pause: 0,
	ends: true,
	piece: (index) => `Piece ${index}. `
};
let script: Script = HEALTHY;

function modelStream({ pieces, pause, ends, piece }: Script, signal: AbortSignal | undefined) {
	return new ReadableStream<LanguageModelV4StreamPart>({
		async start(controller) {
			signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true });
			controller.enqueue({ type: 'stream-start', warnings: [] });
			if (pieces > 0) controller.enqueue({ type: 'text-start', id: 'text-1' });
			for (let index = 1; index <= pieces; index++) {
				await new Promise((resolve) => setTimeout(resolve, pause));
				controller.enqueue({ type: 'text-delta', id: 'text-1', delta: piece(index) });
			}
			if (!ends) return;
			controller.enqueue({ type: 'text-end', id: 'text-1' });
			controller.enqueue({
				type: 'finish',
				finishReason: { unified: 'stop', raw: 'stop' },
				usage
			});
			controller.close();
		}
	});
}

aiChatAgent.options.languageModel = new MockLanguageModelV4({
	doStream: async ({ abortSignal }) => {
		if (script.fails) throw new Error('provider unavailable');
		if (!script.connects) {
			await new Promise((_resolve, reject) => {
				abortSignal?.addEventListener('abort', () => reject(abortSignal.reason), { once: true });
			});
		}
		return { stream: modelStream(script, abortSignal) };
	}
});

const agentComponent = await preloadComponent.agent();
const rateLimiterComponent = await preloadComponent.rateLimiter();
const betterAuthComponent = await preloadComponent.betterAuth();

let refunds = 0;
let billing: () => Response;

function keepContextAcrossFakeTimers() {
	const schedule = globalThis.setTimeout;
	vi.stubGlobal('setTimeout', (run: () => void, delay?: number) =>
		schedule(AsyncResource.bind(run), delay)
	);
}

const separateAppIdsFromComponentIds = (t: TestConvex<typeof schema>) =>
	t.run(async (ctx) => {
		for (let skipped = 0; skipped < 200; skipped++) {
			await ctx.db.delete(
				'aiChatMessageReceipts',
				await ctx.db.insert('aiChatMessageReceipts', { userId: 'skipped' })
			);
		}
	});

async function openChat() {
	const t = convexTest(schema, convexModules);
	agentComponent.register(t);
	rateLimiterComponent.register(t);
	betterAuthComponent.register(t);
	await separateAppIdsFromComponentIds(t);
	const { caller, userId } = await signInAs(t, 'account');
	const { threadId } = await caller.mutation(api.aiChat.threads.createThread, {});

	return {
		send: (prompt: string) =>
			caller.mutation(api.aiChat.messages.sendMessage, { threadId, prompt }),
		retry: (promptMessageId: string) =>
			t.run((ctx) => startReply(ctx, { threadId, promptMessageId }, userId)),
		deleteChat: () => caller.mutation(api.aiChat.threads.deleteThread, { threadId }),
		closeAccount: () => t.run((ctx) => commitClosure(ctx, { _id: userId }, [])),
		openReplies: () => t.run((ctx) => ctx.db.query('aiChatOpenReplies').take(10)),
		async pass(seconds: number) {
			for (let second = 0; second < seconds; second++) {
				await vi.advanceTimersByTimeAsync(SECOND);
			}
		},
		async replies() {
			const { page } = await t.query(components.agent.messages.listMessagesByThreadId, {
				threadId,
				order: 'asc',
				statuses: ['success'],
				paginationOpts: { cursor: null, numItems: 100 }
			});
			return page
				.filter((row) => row.message?.role === 'assistant')
				.map((row) => ({
					text: row.text,
					notice: row.providerMetadata?.system?.notice
				}));
		},
		liveStreams: () => t.query(components.agent.streams.list, { threadId })
	};
}

const lostReplies = () =>
	[console.info, console.warn, console.error, console.log]
		.flatMap((method) => vi.mocked(method).mock.calls)
		.filter((call) => JSON.stringify(call).includes('ai_chat_reply_lost')).length;

const notice = { text: FAILED, notice: AI_CHAT_GENERATION_FAILED_NOTICE };

beforeEach(() => {
	vi.useFakeTimers();
	keepContextAcrossFakeTimers();
	vi.stubEnv('AUTUMN_SECRET_KEY', 'am_sk_test_replies');
	vi.stubEnv('OPENROUTER_API_KEY', 'sk-or-test-replies');
	script = HEALTHY;
	refunds = 0;
	billing = () => Response.json({ allowed: true });
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string) => {
			if (!url.endsWith('/track')) return billing();
			refunds += 1;
			return new Response(null, { status: 204 });
		})
	);
	for (const method of ['info', 'warn', 'error', 'log'] as const) {
		vi.spyOn(console, method).mockImplementation(() => {});
	}
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

describe('an AI chat reply', () => {
	it.each([
		['the model never answers the request', { connects: false }],
		['the model answers and sends nothing', { pieces: 0, ends: false }],
		['the model stops in the middle', { pieces: 2, pause: SECOND, ends: false }]
	])('fails after a minute of silence and frees the chat when %s', async (_, silent) => {
		const chat = await openChat();
		script = { ...HEALTHY, ...silent };
		await chat.send('Hi');

		await chat.pass(50);
		expect(await chat.replies()).toEqual([]);
		await chat.pass(20);

		expect(await chat.replies()).toEqual([notice]);
		expect(await chat.liveStreams()).toEqual([]);

		script = HEALTHY;
		await chat.send('Again');
		await chat.pass(70);
		expect(await chat.replies()).toEqual([notice, { text: 'Piece 1. ', notice: undefined }]);
		expect(refunds).toBe(1);
	});

	it.each([
		[4, 6],
		[20, 30]
	])('keeps a reply that produces text for %i minutes', async (_, pieces) => {
		const chat = await openChat();
		script = { ...HEALTHY, pieces, pause: 40 * SECOND };
		await chat.send('Hi');

		await chat.pass(pieces * 40 + 60);

		const replies = await chat.replies();
		expect(replies).toHaveLength(1);
		expect(replies[0]?.text).toContain(`Piece ${pieces}.`);
		expect(refunds).toBe(0);
	});

	it('fails once and is refunded once when its action ends from outside', async () => {
		const chat = await openChat();
		vi.mocked(agentUsage.makeAgentUsageSink).mockImplementationOnce(() => {
			throw new Error('the action ended');
		});
		await chat.send('Hi');

		await chat.pass(35);
		expect(await chat.replies()).toEqual([notice]);
		expect(lostReplies()).toBe(1);

		await chat.send('Again');
		await chat.pass(70);
		expect(await chat.replies()).toEqual([notice, { text: 'Piece 1. ', notice: undefined }]);
		expect(refunds).toBe(1);
	});

	it('is logged as lost only when its action could not tell', async () => {
		const chat = await openChat();
		script = { ...HEALTHY, fails: true };
		await chat.send('Hi');

		await chat.pass(70);

		expect(await chat.replies()).toEqual([notice]);
		expect(lostReplies()).toBe(0);
	});

	it('stays as delivered when its action fails afterwards', async () => {
		const chat = await openChat();
		vi.mocked(agentUsage.makeAgentUsageSink).mockImplementationOnce(() => ({
			usageHandler: () => {},
			collect: () => {
				throw new Error('the action ended');
			}
		}));
		await chat.send('Hi');

		await chat.pass(35);

		expect(await chat.replies()).toEqual([{ text: 'Piece 1. ', notice: undefined }]);
		expect(refunds).toBe(0);
	});

	it('is never refunded when an outage admitted it uncounted', async () => {
		const chat = await openChat();
		billing = () => Response.json({ message: 'unavailable' }, { status: 503 });
		script = { ...HEALTHY, connects: false };
		await chat.send('Hi');

		await chat.pass(70);

		expect(await chat.replies()).toEqual([notice]);
		expect(refunds).toBe(0);
	});

	it('keeps a long reply whose text has no spaces or punctuation', async () => {
		const chat = await openChat();
		script = { ...HEALTHY, pieces: 4, pause: 40 * SECOND, piece: (index) => `abc${index}` };
		await chat.send('Hi');

		await chat.pass(200);

		expect(await chat.replies()).toEqual([{ text: 'abc1abc2abc3abc4', notice: undefined }]);
		expect(refunds).toBe(0);
	});

	it('is left alone by the check of an earlier attempt', async () => {
		const chat = await openChat();
		script = { ...HEALTHY, fails: true };
		const { messageId } = await chat.send('Hi');
		await chat.pass(10);
		expect(await chat.replies()).toEqual([notice]);

		script = { ...HEALTHY, pause: 40 * SECOND };
		await chat.retry(messageId);
		await chat.pass(80);

		expect(await chat.replies()).toEqual([notice, { text: 'Piece 1. ', notice: undefined }]);
		expect(refunds).toBe(1);
	});

	it('tells and refunds a second attempt that ends from outside', async () => {
		const chat = await openChat();
		script = { ...HEALTHY, fails: true };
		const { messageId } = await chat.send('Hi');
		await chat.pass(10);
		expect(refunds).toBe(1);

		vi.mocked(agentUsage.makeAgentUsageSink).mockImplementationOnce(() => {
			throw new Error('the action ended');
		});
		await chat.retry(messageId);
		await chat.pass(70);

		expect(await chat.replies()).toEqual([notice, notice]);
		expect(refunds).toBe(2);
	});

	it.each([
		['the chat is deleted', 'deleteChat'],
		['the account is closed', 'closeAccount']
	] as const)('is refunded once and leaves no record when %s meanwhile', async (_, leave) => {
		const chat = await openChat();
		script = { ...HEALTHY, connects: false };
		await chat.send('Hi');
		await chat.pass(10);
		expect(await chat.openReplies()).toHaveLength(1);
		await chat[leave]();

		await chat.pass(90);

		expect(refunds).toBe(1);
		expect(await chat.openReplies()).toEqual([]);
	});

	it('leaves no record once it is delivered', async () => {
		const chat = await openChat();
		await chat.send('Hi');

		await chat.pass(35);

		expect(await chat.replies()).toHaveLength(1);
		expect(await chat.openReplies()).toEqual([]);
	});
});
