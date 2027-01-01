// @vitest-environment node
/// <reference types="vite/client" />
import type { MessageDoc } from '@convex-dev/agent/validators';
import { AsyncResource } from 'node:async_hooks';
import type { LanguageModelV4StreamPart } from '@ai-sdk/provider';
import { MockLanguageModelV4 } from 'ai/test';
import { convexTest, type TestConvex } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components } from '../../../convex/_generated/api';
import schema from '../../../convex/schema';
import * as agentUsage from '../../aiUsage/agentUsage';
import { AI_CHAT_GENERATION_FAILED_NOTICE, AI_CHAT_STOPPED_NOTICE } from '../../constants';
import { preloadComponent } from '../../convexComponents.fixtures';
import { convexModules } from '../../convexTest.modules';
import { commitClosure } from '../../account/closure';
import { signInAs } from '../../sessions.fixtures';
import { aiChatAgent } from '../agent';
import { AI_CHAT_ERROR_CODES } from '../errors';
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
	toolCalls: number;
};
const HEALTHY: Script = {
	connects: true,
	fails: false,
	pieces: 1,
	pause: 0,
	ends: true,
	piece: (index) => `Piece ${index}. `,
	toolCalls: 0
};
let script: Script = HEALTHY;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function modelStream({ pieces, pause, ends, piece }: Script, signal: AbortSignal | undefined) {
	return new ReadableStream<LanguageModelV4StreamPart>({
		async start(controller) {
			signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true });
			controller.enqueue({ type: 'stream-start', warnings: [] });
			if (pieces > 0) controller.enqueue({ type: 'text-start', id: 'text-1' });
			for (let index = 1; index <= pieces; index++) {
				await wait(pause);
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

function toolCallStream() {
	return new ReadableStream<LanguageModelV4StreamPart>({
		start(controller) {
			controller.enqueue({ type: 'stream-start', warnings: [] });
			controller.enqueue({
				type: 'tool-call',
				toolCallId: crypto.randomUUID(),
				toolName: 'getGeocoding',
				input: JSON.stringify({ location: 'Aachen' })
			});
			controller.enqueue({
				type: 'finish',
				finishReason: { unified: 'tool-calls', raw: 'tool-calls' },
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
		if (script.toolCalls > 0) {
			script = { ...script, toolCalls: script.toolCalls - 1 };
			return { stream: toolCallStream() };
		}
		return { stream: modelStream(script, abortSignal) };
	}
});

const agentComponent = await preloadComponent.agent();
const rateLimiterComponent = await preloadComponent.rateLimiter();
const betterAuthComponent = await preloadComponent.betterAuth();

let refunds = 0;
let billing: () => Response | Promise<Response>;
let toolTime = 0;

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
	const { caller: stranger } = await signInAs(t, 'account');
	const { threadId } = await caller.mutation(api.aiChat.threads.createThread, {});

	return {
		stop: () => caller.mutation(api.aiChat.messages.stopReply, { threadId }),
		retry: () => caller.mutation(api.aiChat.messages.retryReply, { threadId }),
		strangerStops: () => stranger.mutation(api.aiChat.messages.stopReply, { threadId }),
		strangerRetries: () => stranger.mutation(api.aiChat.messages.retryReply, { threadId }),
		async shown(numItems = 50) {
			const { page } = await caller.query(api.aiChat.messages.listMessages, {
				threadId,
				paginationOpts: { cursor: null, numItems }
			});
			return page.map(({ role, text, metadata }) => {
				const { providerMetadata } = (metadata ?? {}) as Pick<MessageDoc, 'providerMetadata'>;
				return { role, text, notice: providerMetadata?.system?.notice };
			});
		},
		async sendFile(prompt: string) {
			const storageId = await t.run((ctx) => ctx.storage.store(new Blob(['report'])));
			const { fileId } = await t.mutation(components.agent.files.addFile, {
				storageId,
				hash: crypto.randomUUID(),
				mediaType: 'text/plain',
				filename: 'report.txt'
			});
			await t.run((ctx) => ctx.db.insert('fileOwners', { fileId, ownerId: userId }));
			await caller.mutation(api.aiChat.messages.sendMessage, {
				threadId,
				prompt,
				fileIds: [fileId]
			});
			return fileId;
		},
		async prompts() {
			const { page } = await t.query(components.agent.messages.listMessagesByThreadId, {
				threadId,
				order: 'asc',
				paginationOpts: { cursor: null, numItems: 100 }
			});
			return page
				.filter((row) => row.message?.role === 'user')
				.map(({ text, fileIds }) => ({ text, fileIds }));
		},
		send: (prompt: string) =>
			caller.mutation(api.aiChat.messages.sendMessage, { threadId, prompt }),
		answerAgain: (promptMessageId: string) =>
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
		failedJobs: () =>
			t.run(async (ctx) => {
				const jobs = await ctx.db.system.query('_scheduled_functions').collect();
				return jobs.filter((job) => job.state.kind === 'failed').map((job) => job.name);
			}),
		liveStreams: () => t.query(components.agent.streams.list, { threadId }),
		async stored() {
			const { page } = await t.query(components.agent.messages.listMessagesByThreadId, {
				threadId,
				order: 'asc',
				paginationOpts: { cursor: null, numItems: 100 }
			});
			return {
				thread: await t.query(components.agent.threads.getThread, { threadId }),
				messages: page,
				streams: await t.query(components.agent.streams.list, {
					threadId,
					statuses: ['streaming', 'finished', 'aborted']
				}),
				chats: await t.run((ctx) => ctx.db.query('aiChatThreads').take(10)),
				openReplies: await t.run((ctx) => ctx.db.query('aiChatOpenReplies').take(10))
			};
		}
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
	toolTime = 0;
	billing = () => Response.json({ allowed: true });
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string) => {
			if (url.includes('open-meteo')) {
				await wait(toolTime);
				return Response.json({ results: [{ latitude: 50.8, longitude: 6.1, name: 'Aachen' }] });
			}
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
		await chat.answerAgain(messageId);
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
		await chat.answerAgain(messageId);
		await chat.pass(70);

		expect(await chat.replies()).toEqual([notice, notice]);
		expect(refunds).toBe(2);
	});

	it('is refunded once and leaves no record when the account is closed meanwhile', async () => {
		const chat = await openChat();
		script = { ...HEALTHY, connects: false };
		await chat.send('Hi');
		await chat.pass(10);
		expect(await chat.openReplies()).toHaveLength(1);
		await chat.closeAccount();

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

describe('stopping an AI chat reply', () => {
	const prompt = { role: 'user', text: 'Hi', notice: undefined };
	const stoppedWith = (text: string) => ({
		role: 'assistant',
		text,
		notice: AI_CHAT_STOPPED_NOTICE
	});

	it('keeps the text written so far and charges for the reply', async () => {
		const chat = await openChat();
		script = { ...HEALTHY, pieces: 6, pause: 2 * SECOND };
		await chat.send('Hi');
		await chat.pass(5);

		await chat.stop();

		expect(await chat.shown()).toEqual([prompt, stoppedWith('Piece 1. Piece 2. ')]);
		await chat.pass(80);
		expect(await chat.shown()).toEqual([prompt, stoppedWith('Piece 1. Piece 2. ')]);
		expect(await chat.liveStreams()).toEqual([]);
		expect(refunds).toBe(0);
	});

	it.each([
		['as soon as the message is sent', 0, { pieces: 3, pause: SECOND }],
		['while the model is silent', 3, { connects: false }]
	])('ends it without any text %s', async (_, seconds, model) => {
		const chat = await openChat();
		script = { ...HEALTHY, ...model };
		await chat.send('Hi');
		await chat.pass(seconds);

		await chat.stop();

		expect(await chat.shown()).toEqual([prompt, stoppedWith('')]);
		await chat.pass(80);
		expect(await chat.shown()).toEqual([prompt, stoppedWith('')]);
		expect(await chat.liveStreams()).toEqual([]);
		expect(refunds).toBe(0);
	});

	it('stays stopped and charged when its action ends from outside afterwards', async () => {
		const chat = await openChat();
		vi.mocked(agentUsage.makeAgentUsageSink).mockImplementationOnce(() => ({
			usageHandler: () => {},
			collect: () => {
				throw new Error('the action ended');
			}
		}));
		script = { ...HEALTHY, pieces: 6, pause: 2 * SECOND };
		await chat.send('Hi');
		await chat.pass(5);

		await chat.stop();
		await chat.pass(80);

		expect(await chat.shown()).toEqual([prompt, stoppedWith('Piece 1. Piece 2. ')]);
		expect(await chat.failedJobs()).toHaveLength(1);
		expect(await chat.openReplies()).toEqual([]);
		expect(refunds).toBe(0);
	});

	it('leaves a page whole that ends inside the stopped reply', async () => {
		const chat = await openChat();
		await chat.send('Hi');
		await chat.stop();
		expect(await chat.shown(1)).toEqual([stoppedWith('')]);

		script = { ...HEALTHY, pieces: 6, pause: 2 * SECOND };
		await chat.send('Hi');
		await chat.pass(5);
		await chat.stop();

		expect(await chat.shown(1)).toEqual([]);
		expect(await chat.shown(2)).toEqual([stoppedWith('Piece 1. Piece 2. ')]);
	});

	it('shows one reply when a tool returns after the stop', async () => {
		const chat = await openChat();
		script = { ...HEALTHY, toolCalls: 1 };
		toolTime = 3 * SECOND;
		await chat.send('Hi');
		await chat.pass(1);

		await chat.stop();
		await chat.pass(80);

		expect(await chat.shown()).toEqual([prompt, stoppedWith('')]);
		for (const numItems of [1, 2, 3]) expect(await chat.shown(numItems)).toEqual([]);
		expect(await chat.shown(4)).toEqual([stoppedWith('')]);
	});

	it.each([
		['the quota denies it', () => Response.json({ allowed: false })],
		['the quota cannot be read', () => new Response(null, { status: 400 })]
	])('stays stopped when %s afterwards', async (_, answer) => {
		const chat = await openChat();
		billing = async () => {
			await wait(3 * SECOND);
			return answer();
		};
		await chat.send('Hi');
		await chat.pass(1);

		await chat.stop();
		await chat.pass(80);

		expect(await chat.shown()).toEqual([prompt, stoppedWith('')]);
		expect(await chat.replies()).toHaveLength(1);
	});

	it('leaves an earlier reply alone that ended on a tool result', async () => {
		const chat = await openChat();
		script = { ...HEALTHY, toolCalls: 5 };
		await chat.send('Hi');
		await chat.pass(5);
		script = { ...HEALTHY, pieces: 6, pause: 2 * SECOND };
		await chat.send('And?');
		await chat.pass(5);

		await chat.stop();

		expect(await chat.shown()).toEqual([
			prompt,
			{ role: 'assistant', text: '', notice: undefined },
			{ role: 'user', text: 'And?', notice: undefined },
			stoppedWith('Piece 1. Piece 2. ')
		]);
	});

	it('leaves a finished reply as it is', async () => {
		const chat = await openChat();
		await chat.send('Hi');
		await chat.pass(5);

		await chat.stop();

		expect(await chat.shown()).toEqual([
			prompt,
			{ role: 'assistant', text: 'Piece 1. ', notice: undefined }
		]);
	});

	it('is refused to anyone but the owner of the chat', async () => {
		const chat = await openChat();
		script = { ...HEALTHY, pieces: 3, pause: 2 * SECOND };
		await chat.send('Hi');
		await chat.pass(3);

		await expect(chat.strangerStops()).rejects.toMatchObject({
			data: { code: AI_CHAT_ERROR_CODES.threadNotFound }
		});

		await chat.pass(10);
		expect(await chat.replies()).toEqual([
			{ text: 'Piece 1. Piece 2. Piece 3. ', notice: undefined }
		]);
	});
});

describe('deleting an AI chat while it replies', () => {
	const nothing = { thread: null, messages: [], streams: [], chats: [], openReplies: [] };

	it.each([
		['before the reply starts', 0, {}],
		['while the reply is written', 5, { pieces: 20, pause: 2 * SECOND }],
		['while the model is silent', 3, { connects: false }],
		['while a tool runs', 1, { toolCalls: 1 }]
	])('ends the reply, keeps the charge and leaves nothing stored %s', async (_, seconds, model) => {
		const chat = await openChat();
		script = { ...HEALTHY, ...model };
		toolTime = 3 * SECOND;
		await chat.send('Hi');
		await chat.pass(seconds);

		await chat.deleteChat();

		expect(await chat.openReplies()).toEqual([]);
		await chat.pass(6 * 60);
		expect(await chat.stored()).toEqual(nothing);
		expect(await chat.failedJobs()).toEqual([]);
		expect(refunds).toBe(0);
	});

	it('stops reading from the model', async () => {
		const chat = await openChat();
		let read = 0;
		script = {
			...HEALTHY,
			pieces: 60,
			pause: 2 * SECOND,
			piece: (index) => {
				read = index;
				return `Piece ${index}. `;
			}
		};
		await chat.send('Hi');
		await chat.pass(5);

		await chat.deleteChat();
		await chat.pass(130);

		expect(read).toBeLessThan(10);
	});
});

describe('retrying an AI chat reply', () => {
	const answered = [
		{ role: 'user', text: 'Hi', notice: undefined },
		{ role: 'assistant', text: 'Piece 1. ', notice: undefined }
	];

	async function failedChat() {
		const chat = await openChat();
		script = { ...HEALTHY, connects: false };
		await chat.send('Hi');
		await chat.pass(70);
		script = HEALTHY;
		return chat;
	}

	it('answers the same message again after a failure', async () => {
		const chat = await failedChat();

		await chat.retry();
		await chat.pass(5);

		expect(await chat.shown()).toEqual(answered);
	});

	it('answers the same message again while the stopped model is still silent', async () => {
		const chat = await openChat();
		script = { ...HEALTHY, connects: false };
		await chat.send('Hi');
		await chat.pass(3);
		await chat.stop();
		script = HEALTHY;

		await chat.retry();
		await chat.pass(90);

		expect(await chat.shown()).toEqual(answered);
		expect(refunds).toBe(0);
		expect(await chat.failedJobs()).toEqual([]);
	});

	it('can be stopped like the first reply', async () => {
		const chat = await openChat();
		script = { ...HEALTHY, pieces: 6, pause: 2 * SECOND };
		await chat.send('Hi');
		await chat.pass(3);
		await chat.stop();
		await chat.retry();
		await chat.pass(5);

		await chat.stop();

		await chat.pass(80);
		expect(await chat.shown()).toEqual([
			{ role: 'user', text: 'Hi', notice: undefined },
			{ role: 'assistant', text: 'Piece 1. Piece 2. ', notice: AI_CHAT_STOPPED_NOTICE }
		]);
	});

	it('can be stopped right after a reply that found the AI unavailable', async () => {
		const chat = await openChat();
		await chat.send('Hi');
		vi.stubEnv('OPENROUTER_API_KEY', '');
		await chat.pass(1);
		expect(await chat.replies()).toMatchObject([{ notice: AI_CHAT_GENERATION_FAILED_NOTICE }]);
		vi.stubEnv('OPENROUTER_API_KEY', 'sk-or-test-replies');
		script = { ...HEALTHY, pieces: 6, pause: 2 * SECOND };
		await chat.retry();
		await chat.pass(5);

		await chat.stop();

		expect(await chat.shown()).toEqual([
			{ role: 'user', text: 'Hi', notice: undefined },
			{ role: 'assistant', text: 'Piece 1. Piece 2. ', notice: AI_CHAT_STOPPED_NOTICE }
		]);
	});

	it('keeps the files of the message', async () => {
		const chat = await openChat();
		script = { ...HEALTHY, pieces: 3, pause: 2 * SECOND };
		const fileId = await chat.sendFile('Read this');
		await chat.pass(3);
		await chat.stop();

		await chat.retry();

		expect(await chat.prompts()).toEqual([{ text: 'Read this', fileIds: [fileId] }]);
	});

	it('changes nothing when the last reply was delivered', async () => {
		const chat = await openChat();
		await chat.send('Hi');
		await chat.pass(5);

		expect(await chat.retry()).toBeNull();

		await chat.pass(5);
		expect(await chat.shown()).toEqual(answered);
	});

	it('is refused to anyone but the owner of the chat', async () => {
		const chat = await failedChat();

		await expect(chat.strangerRetries()).rejects.toMatchObject({
			data: { code: AI_CHAT_ERROR_CODES.threadNotFound }
		});

		await chat.pass(5);
		expect(await chat.replies()).toEqual([notice]);
	});
});
