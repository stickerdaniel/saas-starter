// @vitest-environment node
/// <reference types="vite/client" />
import type { LanguageModelV4StreamPart } from '@ai-sdk/provider';
import { MockLanguageModelV4 } from 'ai/test';
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { components, internal } from '../../../convex/_generated/api';
import schema from '../../../convex/schema';
import type * as RateLimit from '../../rateLimit';
import { BILLING_OUTAGE_LIMITS } from '../../rateLimit';
import { preloadComponent } from '../../convexComponents.fixtures';
import { convexModules } from '../../convexTest.modules';
import { aiChatAgent } from '../agent';
import { aiChatRateLimiter } from '../rateLimit';

const DEPLOYMENT_BUDGET = vi.hoisted(() => 7);

vi.mock('../../rateLimit', async (importOriginal) => {
	const actual = await importOriginal<typeof RateLimit>();
	return {
		...actual,
		BILLING_OUTAGE_LIMITS: {
			...actual.BILLING_OUTAGE_LIMITS,
			aiChatRepliesPerDeployment: DEPLOYMENT_BUDGET
		}
	};
});

const ALLOWANCE = BILLING_OUTAGE_LIMITS.aiChatRepliesPerAccount;
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const NOON = Date.UTC(2026, 10, 30, 12);
const REPLY = 'Hello there';
const UNAVAILABLE = "This reply couldn't be generated because AI is unavailable.";

const usage = {
	inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
	outputTokens: { total: 1, text: 1, reasoning: 0 }
};

let generations = 0;
let failGeneration = false;
aiChatAgent.options.languageModel = new MockLanguageModelV4({
	doStream: async () => {
		generations += 1;
		if (failGeneration) throw new Error('model unavailable');
		const parts: LanguageModelV4StreamPart[] = [
			{ type: 'stream-start', warnings: [] },
			{ type: 'text-start', id: 'text-1' },
			{ type: 'text-delta', id: 'text-1', delta: REPLY },
			{ type: 'text-end', id: 'text-1' },
			{ type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage }
		];
		return {
			stream: new ReadableStream({
				start(controller) {
					for (const part of parts) controller.enqueue(part);
					controller.close();
				}
			})
		};
	}
});

const agentComponent = await preloadComponent.agent();
const rateLimiterComponent = await preloadComponent.rateLimiter();
const betterAuthComponent = await preloadComponent.betterAuth();

type Answer = () => Response;
let checkAnswer: Answer = () => Response.json({ message: 'unavailable' }, { status: 503 });
let autumnRequests: string[] = [];

function harness() {
	const t = convexTest(schema, convexModules);
	agentComponent.register(t);
	rateLimiterComponent.register(t);
	betterAuthComponent.register(t);
	return t;
}
type Harness = ReturnType<typeof harness>;

async function account(t: Harness, name: string) {
	const now = Date.now();
	const user = (await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'user',
			data: {
				name,
				email: `${name}@example.com`,
				emailVerified: true,
				role: 'user',
				createdAt: now,
				updatedAt: now
			}
		}
	})) as { _id: string };
	const userId = user._id;
	const { _id: threadId } = await t.mutation(components.agent.threads.createThread, { userId });
	await t.run((ctx) =>
		ctx.db.insert('aiChatThreads', { threadId, userId, createdAt: now, isWarm: false })
	);

	async function replyText(order: number) {
		const { page } = await t.query(components.agent.messages.listMessagesByThreadId, {
			threadId,
			order: 'asc',
			paginationOpts: { cursor: null, numItems: 100 }
		});
		return page.find((message) => message.message?.role === 'assistant' && message.order === order)
			?.text;
	}

	return {
		userId,
		async turn() {
			const {
				messages: [prompt]
			} = await t.mutation(components.agent.messages.addMessages, {
				threadId,
				userId,
				messages: [{ message: { role: 'user', content: 'Hi' } }]
			});
			await t
				.action(internal.aiChat.messages.createAIResponse, {
					threadId,
					promptMessageId: prompt!._id,
					userId
				})
				.catch(() => undefined);
			return await replyText(prompt!.order);
		},
		allowanceLeft: () =>
			t.run(
				async (ctx) =>
					(await aiChatRateLimiter.getValue(ctx, 'aiChatOutageAllowance', { key: userId })).value
			)
	};
}

const budgetLeft = (t: Harness) =>
	t.run(async (ctx) => (await aiChatRateLimiter.getValue(ctx, 'aiChatOutageBudget')).value);

async function turns(owner: Awaited<ReturnType<typeof account>>, count: number) {
	const results: Array<string | undefined> = [];
	for (let i = 0; i < count; i++) results.push(await owner.turn());
	return results;
}

const replies = (count: number) => Array<string>(count).fill(REPLY);

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(NOON);
	vi.stubEnv('AUTUMN_SECRET_KEY', 'am_sk_test_outage_admission');
	vi.stubEnv('OPENROUTER_API_KEY', 'sk-or-test-outage-admission');
	generations = 0;
	failGeneration = false;
	autumnRequests = [];
	checkAnswer = () => Response.json({ message: 'unavailable' }, { status: 503 });
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string) => {
			autumnRequests.push(url);
			return url.endsWith('/track') ? new Response(null, { status: 204 }) : checkAnswer();
		})
	);
	for (const method of ['info', 'warn', 'error'] as const) {
		vi.spyOn(console, method).mockImplementation(() => {});
	}
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('an AI reply while Autumn refuses or is down', () => {
	it.each([401, 429])('generates nothing for a %i and takes no allowance', async (status) => {
		checkAnswer = () => Response.json({ message: 'refused' }, { status });
		const t = harness();
		const ada = await account(t, 'ada');

		expect(await ada.turn()).toBe(UNAVAILABLE);

		expect(generations).toBe(0);
		expect(await ada.allowanceLeft()).toBe(ALLOWANCE);
		expect(await budgetLeft(t)).toBe(DEPLOYMENT_BUDGET);
	});

	it('generates during an outage until the account allowance is spent', async () => {
		const t = harness();
		const ada = await account(t, 'ada');

		expect(await turns(ada, ALLOWANCE + 1)).toEqual([...replies(ALLOWANCE), UNAVAILABLE]);
		expect(generations).toBe(ALLOWANCE);
	});

	it('stops two accounts together at the deployment budget', async () => {
		const t = harness();
		const ada = await account(t, 'ada');
		const bob = await account(t, 'bob');

		expect(await turns(ada, ALLOWANCE + 1)).toEqual([...replies(ALLOWANCE), UNAVAILABLE]);
		expect(await budgetLeft(t)).toBe(DEPLOYMENT_BUDGET - ALLOWANCE);

		const left = DEPLOYMENT_BUDGET - ALLOWANCE;
		expect(await turns(bob, left + 1)).toEqual([...replies(left), UNAVAILABLE]);
		expect(await bob.allowanceLeft()).toBe(ALLOWANCE - left);
		expect(generations).toBe(DEPLOYMENT_BUDGET);
	});

	it('admits no more than the budget for concurrent accounts', async () => {
		const t = harness();
		const owners = await Promise.all(['ada', 'bob', 'cy'].map((name) => account(t, name)));

		const results = await Promise.all(
			owners.flatMap((owner) => Array.from({ length: ALLOWANCE }, () => owner.turn()))
		);

		expect(results.filter((text) => text === REPLY)).toHaveLength(DEPLOYMENT_BUDGET);
		expect(results.filter((text) => text === UNAVAILABLE)).toHaveLength(
			owners.length * ALLOWANCE - DEPLOYMENT_BUDGET
		);
		expect(generations).toBe(DEPLOYMENT_BUDGET);
		expect(await budgetLeft(t)).toBe(0);
	});

	it('opens a new allowance and budget at each UTC hour and not before', async () => {
		vi.setSystemTime(NOON - MINUTE);
		const t = harness();
		const ada = await account(t, 'ada');
		const bob = await account(t, 'bob');

		await turns(ada, ALLOWANCE);
		await turns(bob, DEPLOYMENT_BUDGET - ALLOWANCE);
		vi.setSystemTime(NOON - MINUTE / 2);
		expect(await ada.turn()).toBe(UNAVAILABLE);
		expect(await bob.turn()).toBe(UNAVAILABLE);

		vi.setSystemTime(NOON);
		expect(await turns(ada, ALLOWANCE + 1)).toEqual([...replies(ALLOWANCE), UNAVAILABLE]);
		vi.setSystemTime(NOON + HOUR - MINUTE / 2);
		expect(await ada.turn()).toBe(UNAVAILABLE);
		vi.setSystemTime(NOON + HOUR);
		expect(await ada.turn()).toBe(REPLY);
	});

	it('refunds a failed counted turn and never a failed outage turn', async () => {
		const t = harness();
		const ada = await account(t, 'ada');
		failGeneration = true;

		await ada.turn();
		expect(autumnRequests.filter((url) => url.endsWith('/track'))).toEqual([]);

		checkAnswer = () => Response.json({ allowed: true });
		await ada.turn();
		expect(autumnRequests.filter((url) => url.endsWith('/track'))).toEqual([
			'https://api.useautumn.com/v1/track'
		]);
		expect(generations).toBe(2);
	});
});
