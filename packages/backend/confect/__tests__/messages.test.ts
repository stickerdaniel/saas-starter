// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest } from 'convex-test';
import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components, internal } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import schema from '../../convex/schema';
import authSchema from '../../convex-components/betterAuth/schema';
import { checkAndCountUsage } from '../autumn';
import { MAX_MESSAGE_LENGTH } from '../constants';
import { preloadComponent } from '../convexComponents.fixtures';
import { convexModules, preloadModules } from '../convexTest.modules';
import { appRateLimiter, BILLING_OUTAGE_LIMITS } from '../rateLimit';

vi.mock('../autumn', () => ({ checkAndCountUsage: vi.fn() }));

const betterAuthModules = await preloadModules(
	import.meta.glob('../../convex-components/betterAuth/**/*.ts')
);
const rateLimiterComponent = await preloadComponent.rateLimiter();

const DAY = 24 * 60 * 60 * 1000;
const SENDS_PER_MINUTE = 5;

const harness = () => {
	const t = convexTest(schema, convexModules);
	t.registerComponent('betterAuth', authSchema, betterAuthModules);
	rateLimiterComponent.register(t);
	return t;
};
type Harness = ReturnType<typeof harness>;

async function signIn(t: Harness, name: string) {
	const now = Date.now();
	const user = (await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'user',
			data: {
				name,
				email: `${name.replaceAll(' ', '.')}@example.com`,
				emailVerified: true,
				role: 'user',
				createdAt: now,
				updatedAt: now
			}
		}
	})) as { _id: string };
	return await startSession(t, user._id);
}

async function startSession(t: Harness, userId: string) {
	const now = Date.now();
	const session = (await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'session',
			data: {
				userId,
				token: crypto.randomUUID(),
				expiresAt: now + DAY,
				createdAt: now,
				updatedAt: now
			}
		}
	})) as { _id: string };
	return { caller: t.withIdentity({ subject: userId, sessionId: session._id }), userId };
}

async function failure(call: Promise<unknown>) {
	const error = await call.then(
		() => undefined,
		(reason: unknown) => reason
	);
	if (!(error instanceof ConvexError)) throw new Error(`Expected a ConvexError, got ${error}`);
	return error.data;
}

const messages = (t: Harness) => t.run(async (ctx) => await ctx.db.query('messages').take(1000));

const scheduled = (t: Harness) =>
	t.run(async (ctx) => await ctx.db.system.query('_scheduled_functions').take(1000));

const communityCapture = (t: Harness) =>
	t.run(
		async (ctx) =>
			await ctx.db
				.query('journeyCaptureStarts')
				.withIndex('by_source', (q) => q.eq('source', 'community'))
				.take(10)
	);

const insertMessage = (t: Harness, userId: string, body: string) =>
	t.run(async (ctx) => await ctx.db.insert('messages', { userId, body }));

const enforce = (t: Harness, userId: string, messageId: Id<'messages'>, outcome: string) => {
	vi.mocked(checkAndCountUsage).mockResolvedValue(outcome as never);
	return t.action(internal.messages.enforceAndTrackMessageUsage, { userId, messageId });
};

const settle = (t: Harness, messageId: Id<'messages'>) =>
	t.mutation(internal.messages.markMessageSettled, { messageId });

beforeEach(() => {
	vi.stubEnv('SITE_URL', 'https://example.test');
	vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret-test-secret-test-secret');
	vi.stubEnv('CAPABILITY_PROFILE', 'production');
	vi.stubEnv('AUTUMN_SECRET_KEY', 'am_sk_test_messages');
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.clearAllMocks();
	vi.useRealTimers();
});

describe('messages access', () => {
	it('refuses list and send without a session and writes nothing', async () => {
		const t = harness();

		await expect(failure(t.query(api.messages.list, {}))).resolves.toBe('Unauthenticated');
		await expect(failure(t.mutation(api.messages.send, { body: 'hello' }))).resolves.toBe(
			'Unauthenticated'
		);

		expect(await messages(t)).toEqual([]);
		expect(await scheduled(t)).toEqual([]);
	});
});

describe('enforceAndTrackMessageUsage', () => {
	it('keeps a counted message and marks it settled', async () => {
		const t = harness();
		const { userId } = await signIn(t, 'Name of owner');
		const messageId = await insertMessage(t, userId, 'hello');

		await enforce(t, userId, messageId, 'counted');

		expect(checkAndCountUsage).toHaveBeenCalledWith({ customerId: userId, featureId: 'messages' });
		expect(await messages(t)).toEqual([
			expect.objectContaining({ body: 'hello', quotaSettledAt: expect.any(Number) })
		]);
	});

	it('removes the message only on a definitive denial', async () => {
		const t = harness();
		const { userId } = await signIn(t, 'Name of owner');
		const messageId = await insertMessage(t, userId, 'hello');

		await enforce(t, userId, messageId, 'denied');

		expect(await messages(t)).toEqual([]);
	});

	it('removes the message when Autumn rejects the check', async () => {
		const t = harness();
		const { userId } = await signIn(t, 'Name of owner');
		const messageId = await insertMessage(t, userId, 'hello');

		await enforce(t, userId, messageId, 'rejected');

		expect(await messages(t)).toEqual([]);
	});

	it('keeps outage posts up to the account allowance and removes the next one', async () => {
		const t = harness();
		const { userId } = await signIn(t, 'Name of owner');
		const { userId: otherId } = await signIn(t, 'Other');
		const allowance = BILLING_OUTAGE_LIMITS.communityPostsPerAccount;

		for (let i = 0; i <= allowance; i++) {
			await enforce(t, userId, await insertMessage(t, userId, `post ${i}`), 'unavailable');
		}
		await enforce(t, otherId, await insertMessage(t, otherId, 'other'), 'unavailable');

		const kept = await messages(t);
		expect(kept.map(({ body }) => body)).toEqual([
			...Array.from({ length: allowance }, (_, i) => `post ${i}`),
			'other'
		]);
		expect(kept.every(({ quotaSettledAt }) => quotaSettledAt !== undefined)).toBe(true);
	});
});

describe('outage allowance', () => {
	it('is not taken for a post that is already settled or gone', async () => {
		const t = harness();
		const { userId } = await signIn(t, 'Name of owner');
		const allowance = BILLING_OUTAGE_LIMITS.communityPostsPerAccount;
		const settled = await insertMessage(t, userId, 'settled');
		await settle(t, settled);
		const gone = await insertMessage(t, userId, 'gone');
		await t.mutation(internal.messages.removeMessage, { messageId: gone });

		for (let i = 0; i < allowance; i++) {
			await enforce(t, userId, settled, 'unavailable');
			await enforce(t, userId, gone, 'unavailable');
		}
		for (let i = 0; i < allowance; i++) {
			await enforce(t, userId, await insertMessage(t, userId, `post ${i}`), 'unavailable');
		}

		const kept = await messages(t);
		expect(kept.map(({ body }) => body)).toEqual([
			'settled',
			...Array.from({ length: allowance }, (_, i) => `post ${i}`)
		]);
		expect(kept.every(({ quotaSettledAt }) => quotaSettledAt !== undefined)).toBe(true);
	});
});

describe('removeMessage', () => {
	it('deletes an existing message', async () => {
		const t = harness();
		const messageId = await insertMessage(t, 'user_1', 'hello');

		await t.mutation(internal.messages.removeMessage, { messageId });

		expect(await messages(t)).toEqual([]);
	});

	it('is a no-op when the message is already gone', async () => {
		const t = harness();
		const messageId = await insertMessage(t, 'user_1', 'hello');
		await t.mutation(internal.messages.removeMessage, { messageId });

		await expect(t.mutation(internal.messages.removeMessage, { messageId })).resolves.toBeNull();
	});
});

describe('send', () => {
	it('does not save or schedule a message without ready billing configuration', async () => {
		const t = harness();
		const { caller } = await signIn(t, 'Ada');
		vi.stubEnv('AUTUMN_SECRET_KEY', '');

		await expect(caller.mutation(api.messages.send, { body: 'hello' })).rejects.toThrow(
			'[capability] billing is'
		);

		expect(await messages(t)).toEqual([]);
		expect(await scheduled(t)).toEqual([]);
	});

	it('refuses an overlong message with its code and limit and writes nothing', async () => {
		const t = harness();
		const { caller } = await signIn(t, 'Ada');

		await expect(
			failure(caller.mutation(api.messages.send, { body: 'x'.repeat(MAX_MESSAGE_LENGTH + 1) }))
		).resolves.toEqual({ code: 'COMMUNITY_MESSAGE_TOO_LONG', maxLength: MAX_MESSAGE_LENGTH });

		expect(await messages(t)).toEqual([]);
		expect(await scheduled(t)).toEqual([]);
		await expect(
			caller.mutation(api.messages.send, { body: 'x'.repeat(MAX_MESSAGE_LENGTH) })
		).resolves.toEqual({ messageId: expect.any(String) });
	});

	it('rejects with a structured error when the rate limit is exhausted', async () => {
		const t = harness();
		const { caller } = await signIn(t, 'Ada');
		for (let i = 0; i < SENDS_PER_MINUTE; i++) {
			await caller.mutation(api.messages.send, { body: `hello ${i}` });
		}

		const data = await failure(caller.mutation(api.messages.send, { body: 'one more' }));

		expect(data).toEqual({ code: 'RATE_LIMITED', retryAfter: expect.any(Number) });
		expect((data as { retryAfter: number }).retryAfter).toBeGreaterThan(0);
		expect(await messages(t)).toHaveLength(SENDS_PER_MINUTE);
		expect(await scheduled(t)).toHaveLength(SENDS_PER_MINUTE);
	});

	it('forwards the limiter delay unchanged and writes nothing', async () => {
		const t = harness();
		const { caller } = await signIn(t, 'Ada');
		vi.spyOn(appRateLimiter, 'limit').mockResolvedValueOnce({ ok: false, retryAfter: 12000 });

		await expect(failure(caller.mutation(api.messages.send, { body: 'hello' }))).resolves.toEqual({
			code: 'RATE_LIMITED',
			retryAfter: 12000
		});
		expect(await messages(t)).toEqual([]);
		expect(await scheduled(t)).toEqual([]);
	});

	it('inserts the message and schedules the quota backstop with its id', async () => {
		const t = harness();
		const { caller, userId } = await signIn(t, 'Ada');

		const result = await caller.mutation(api.messages.send, { body: 'hello' });

		expect(await messages(t)).toEqual([
			expect.objectContaining({ _id: result.messageId, userId, body: 'hello' })
		]);
		expect(await scheduled(t)).toEqual([
			expect.objectContaining({
				name: 'messages:enforceAndTrackMessageUsage',
				args: [{ userId, messageId: result.messageId }]
			})
		]);
	});
});

describe('community message settlement', () => {
	const START = Date.UTC(2026, 9, 8, 12);

	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(START);
	});

	it.each(['counted', 'unavailable'])('keeps and settles a %s message', async (outcome) => {
		const t = harness();
		const { userId } = await signIn(t, 'owner');
		const messageId = await insertMessage(t, userId, 'hello');

		await enforce(t, userId, messageId, outcome);

		const [message] = await messages(t);
		expect(message).toEqual(expect.objectContaining({ body: 'hello' }));
		expect(message?.quotaSettledAt).toBeGreaterThanOrEqual(START);
		expect(message?.quotaSettledAt).toBeLessThan(START + 1000);
		expect(await communityCapture(t)).toEqual([
			expect.objectContaining({ startedAt: message?.quotaSettledAt })
		]);
	});

	it.each(['denied', 'rejected'])('deletes a %s message and records nothing', async (outcome) => {
		const t = harness();
		const { userId } = await signIn(t, 'owner');
		const messageId = await insertMessage(t, userId, 'hello');

		await enforce(t, userId, messageId, outcome);

		expect(await messages(t)).toEqual([]);
		expect(await communityCapture(t)).toEqual([]);
	});

	it('leaves a settled message as it was when settled again', async () => {
		const t = harness();
		const { userId } = await signIn(t, 'owner');
		const messageId = await insertMessage(t, userId, 'hello');

		await settle(t, messageId);
		const settledAt = (await messages(t))[0]?.quotaSettledAt;
		vi.setSystemTime(START + 60_000);
		await settle(t, messageId);

		expect(settledAt).toBeGreaterThanOrEqual(START);
		expect((await messages(t))[0]?.quotaSettledAt).toBe(settledAt);
	});

	it('does nothing for a message that is already gone', async () => {
		const t = harness();
		const { userId } = await signIn(t, 'owner');
		const messageId = await insertMessage(t, userId, 'hello');
		await t.mutation(internal.messages.removeMessage, { messageId });

		await expect(settle(t, messageId)).resolves.toBeNull();

		expect(await communityCapture(t)).toEqual([]);
	});

	it('writes nothing once the owner has been deleted', async () => {
		const t = harness();
		const { userId } = await signIn(t, 'owner');
		const messageId = await insertMessage(t, userId, 'hello');
		await t.mutation(components.betterAuth.adapter.deleteOne, {
			input: { model: 'user', where: [{ field: '_id', operator: 'eq', value: userId }] }
		});

		await settle(t, messageId);

		expect((await messages(t))[0]?.quotaSettledAt).toBeUndefined();
		expect(await communityCapture(t)).toEqual([]);
	});
});

describe('messages.list', () => {
	it('returns the public shape for unsettled and settled messages', async () => {
		const t = harness();
		const { caller, userId } = await signIn(t, 'Name of owner');
		const messageId = await insertMessage(t, userId, 'hello');
		await insertMessage(t, userId, 'later, never settled');
		await settle(t, messageId);
		const { userId: goneId } = await signIn(t, 'Gone');
		await insertMessage(t, goneId, 'from a deleted account');
		await t.mutation(components.betterAuth.adapter.deleteOne, {
			input: { model: 'user', where: [{ field: '_id', operator: 'eq', value: goneId }] }
		});

		const result = await caller.query(api.messages.list, {});

		expect(result).toEqual([
			{
				_id: messageId,
				_creationTime: expect.any(Number),
				userId,
				body: 'hello',
				author: 'Name of owner'
			},
			expect.objectContaining({ body: 'later, never settled', author: 'Name of owner' }),
			expect.objectContaining({ body: 'from a deleted account', author: 'Anonymous' })
		]);
		expect(result[0]).not.toHaveProperty('quotaSettledAt');
	});
});

describe.each(['list', 'listAs'] as const)('community post visibility through %s', (via) => {
	type User = Awaited<ReturnType<typeof signIn>>;

	const bodies = async (t: Harness, user: User) => {
		const listed =
			via === 'list'
				? await user.caller.query(api.messages.list, {})
				: await t.query(internal.messages.listAs, { userId: user.userId });
		return listed.map(({ body }) => body);
	};

	const setup = async () => {
		const t = harness();
		return { t, author: await signIn(t, 'Ada'), other: await signIn(t, 'Bob') };
	};

	beforeEach(() => {
		vi.useFakeTimers();
	});

	it('shows a new post to another user once its quota check settles it', async () => {
		const { t, author, other } = await setup();
		const { messageId } = await author.caller.mutation(api.messages.send, { body: 'hello' });

		expect(await bodies(t, other)).toEqual([]);
		await settle(t, messageId);
		expect(await bodies(t, other)).toEqual(['hello']);
	});

	it('never shows a denied post to another user', async () => {
		const { t, author, other } = await setup();
		const { messageId } = await author.caller.mutation(api.messages.send, { body: 'hello' });

		expect(await bodies(t, other)).toEqual([]);
		await enforce(t, author.userId, messageId, 'denied');
		expect(await bodies(t, other)).toEqual([]);
	});

	it('shows the author their own pending post', async () => {
		const { t, author } = await setup();
		await author.caller.mutation(api.messages.send, { body: 'hello' });

		expect(await bodies(t, author)).toEqual(['hello']);
	});

	it('keeps an unsettled post hidden from others after any wait', async () => {
		const { t, author, other } = await setup();
		await author.caller.mutation(api.messages.send, { body: 'hello' });

		vi.setSystemTime(Date.now() + 365 * DAY);

		expect(await bodies(t, await startSession(t, other.userId))).toEqual([]);
		expect(await bodies(t, await startSession(t, author.userId))).toEqual(['hello']);
	});

	it('shows an unsettled row without the pending marker to everyone', async () => {
		const { t, author, other } = await setup();
		await insertMessage(t, author.userId, 'from before');

		expect(await bodies(t, other)).toEqual(['from before']);
	});

	it('shows a post admitted during an outage to another user', async () => {
		const { t, author, other } = await setup();
		const { messageId } = await author.caller.mutation(api.messages.send, { body: 'hello' });

		expect(await bodies(t, other)).toEqual([]);
		await enforce(t, author.userId, messageId, 'unavailable');
		expect(await bodies(t, other)).toEqual(['hello']);
	});

	it('returns the newest 100 posts a reader may see behind any number of pending posts', async () => {
		const { t, author, other } = await setup();
		await t.run(async (ctx) => {
			for (let i = 0; i < 120; i++) {
				await ctx.db.insert('messages', {
					userId: author.userId,
					body: `settled ${i}`,
					quotaSettledAt: i
				});
			}
			for (let i = 0; i < 250; i++) {
				await ctx.db.insert('messages', {
					userId: author.userId,
					body: `pending ${i}`,
					quotaPending: true
				});
			}
			await ctx.db.insert('messages', { userId: other.userId, body: 'last', quotaSettledAt: 0 });
		});

		expect(await bodies(t, other)).toEqual([
			...Array.from({ length: 99 }, (_, i) => `settled ${i + 21}`),
			'last'
		]);
		expect(await bodies(t, author)).toEqual([
			...Array.from({ length: 99 }, (_, i) => `pending ${i + 151}`),
			'last'
		]);
	});
});
