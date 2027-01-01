// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest } from 'convex-test';
import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components, internal } from '../../convex/_generated/api';
import schema from '../../convex/schema';
import authSchema from '../../convex-components/betterAuth/schema';
import { preloadComponent } from '../convexComponents.fixtures';
import { convexModules, preloadModules } from '../convexTest.modules';
import { signInAs } from '../sessions.fixtures';
import { SUPPORT_ERROR_CODES } from './errors';

const betterAuthModules = await preloadModules(
	import.meta.glob('../../convex-components/betterAuth/**/*.ts')
);
const agentComponent = await preloadComponent.agent();
const rateLimiterComponent = await preloadComponent.rateLimiter();

const harness = () => {
	const t = convexTest(schema, convexModules);
	t.registerComponent('betterAuth', authSchema, betterAuthModules);
	agentComponent.register(t);
	rateLimiterComponent.register(t);
	return t;
};
type Harness = ReturnType<typeof harness>;
type Caller = Pick<Harness, 'query' | 'mutation'>;

async function refusal(call: Promise<unknown>) {
	const error = await call.then(
		() => undefined,
		(reason: unknown) => reason
	);
	if (!(error instanceof ConvexError)) throw new Error(`Expected a ConvexError, got ${error}`);
	return error.data;
}

const supportThreads = (t: Harness) => t.run((ctx) => ctx.db.query('supportThreads').take(100));

const messageContexts = async (t: Harness) =>
	(await t.run((ctx) => ctx.db.query('supportMessageContexts').take(100))).map(
		({ _id, _creationTime, ...context }) => context
	);

const agentMessages = async (t: Harness, threadId: string) =>
	(
		await t.query(components.agent.messages.listMessagesByThreadId, {
			threadId,
			order: 'asc',
			paginationOpts: { numItems: 10, cursor: null }
		})
	).page;

async function ownedThread(t: Harness) {
	const owner = await signInAs(t, 'visitor');
	const { threadId } = await owner.caller.mutation(api.support.threads.getOrCreateWarmThread, {});
	return { threadId, owner };
}

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('support thread access', () => {
	it('refuses to create a thread without a session', async () => {
		const t = harness();

		for (const create of [
			t.mutation(api.support.threads.createThread, {}),
			t.mutation(api.support.threads.getOrCreateWarmThread, {})
		]) {
			expect(await refusal(create)).toEqual({ code: SUPPORT_ERROR_CODES.authenticationRequired });
		}
		expect(await supportThreads(t)).toEqual([]);
	});

	it('refuses an owned thread in the order unknown, unauthenticated, foreign', async () => {
		const t = harness();
		const { threadId } = await ownedThread(t);
		const stranger = await signInAs(t, 'visitor');
		const before = await supportThreads(t);
		const calls = (caller: Caller, args: { threadId: string }) => [
			caller.query(api.support.threads.getThread, args),
			caller.mutation(api.support.threads.updateThreadHandoff, args),
			caller.mutation(api.support.threads.updateNotificationEmail, { ...args, email: 'a@b.co' })
		];

		const cases: Array<[Caller, { threadId: string }, string]> = [
			[t, { threadId: 'thread_missing' }, SUPPORT_ERROR_CODES.threadNotFound],
			[t, { threadId }, SUPPORT_ERROR_CODES.authenticationRequired],
			[stranger.caller, { threadId }, SUPPORT_ERROR_CODES.threadForbidden]
		];
		for (const [caller, args, code] of cases) {
			for (const call of calls(caller, args)) expect(await refusal(call)).toEqual({ code });
		}
		expect(await supportThreads(t)).toEqual(before);
		expect(await agentMessages(t, threadId)).toEqual([]);
	});

	it('lists nothing without an owner and only the own started threads with one', async () => {
		const t = harness();
		const { owner } = await ownedThread(t);
		const { threadId } = await owner.caller.mutation(api.support.threads.createThread, {});
		const stranger = await signInAs(t, 'visitor');
		await stranger.caller.mutation(api.support.threads.createThread, {});

		await expect(t.query(api.support.threads.listThreads, {})).resolves.toEqual({
			page: [],
			isDone: true,
			continueCursor: ''
		});
		const listed = await owner.caller.query(api.support.threads.listThreads, {});
		expect(listed.page.map(({ _id, userId }) => ({ _id, userId }))).toEqual([
			{ _id: threadId, userId: owner.userId }
		]);
	});

	it('shows admin names and avatars to a visitor without an owner', async () => {
		const t = harness();
		const now = Date.now();
		for (const [name, role] of [
			['Ada', 'admin'],
			['Max', 'user']
		]) {
			await t.mutation(components.betterAuth.adapter.create, {
				input: {
					model: 'user',
					data: {
						name,
						email: `${name.toLowerCase()}@example.com`,
						emailVerified: true,
						role,
						createdAt: now,
						updatedAt: now
					}
				}
			});
		}

		await expect(t.query(api.support.threads.getAdminAvatars, {})).resolves.toEqual([
			{ name: 'Ada', image: null }
		]);
	});
});

describe('support notification email', () => {
	it('refuses an invalid address and keeps the stored one', async () => {
		const t = harness();
		const { threadId, owner } = await ownedThread(t);
		const args = { threadId };
		await owner.caller.mutation(api.support.threads.updateNotificationEmail, {
			...args,
			email: ' Ada@Example.COM '
		});

		expect(
			await refusal(
				owner.caller.mutation(api.support.threads.updateNotificationEmail, {
					...args,
					email: 'not-an-email'
				})
			)
		).toEqual({ code: SUPPORT_ERROR_CODES.notificationEmailInvalid });
		await expect(owner.caller.query(api.support.threads.getThread, args)).resolves.toMatchObject({
			notificationEmail: 'ada@example.com'
		});

		await owner.caller.mutation(api.support.threads.updateNotificationEmail, {
			...args,
			email: '  '
		});
		expect((await supportThreads(t))[0]?.notificationEmail).toBeUndefined();
	});
});

describe('support search by the left address', () => {
	it('finds the ticket until the visitor takes the address back', async () => {
		const t = harness();
		const { threadId, owner } = await ownedThread(t);
		const admin = await signInAs(t, 'account');
		await t.mutation(components.betterAuth.adapter.updateOne, {
			input: {
				model: 'user',
				where: [{ field: '_id', operator: 'eq', value: admin.userId }],
				update: { role: 'admin' }
			}
		});
		await t.run(async (ctx) => {
			const [thread] = await ctx.db.query('supportThreads').take(1);
			await ctx.db.patch('supportThreads', thread!._id, { isHandedOff: true });
		});
		const found = async () =>
			(
				await admin.caller.query(api.admin.support.queries.listThreadsForAdmin, {
					filter: 'all',
					search: 'visitor.one@example.com'
				})
			).page.map(({ _id }) => _id);
		const leave = (email: string) =>
			owner.caller.mutation(api.support.threads.updateNotificationEmail, { threadId, email });

		expect(await found()).toEqual([]);
		await leave('Visitor.One@example.com');
		expect(await found()).toEqual([threadId]);

		await t.mutation(internal.support.threads.updateLastMessage, { threadId });
		expect(await found()).toEqual([threadId]);
		await t.mutation(internal.support.threads.updateThreadMetadata, {
			threadId,
			title: 'Language'
		});
		expect(await found()).toEqual([threadId]);

		await leave('');
		expect(await found()).toEqual([]);
	});
});

describe('support handoff route metadata', () => {
	it('records the current route against the saved request message id', async () => {
		const t = harness();
		const { threadId, owner } = await ownedThread(t);

		await owner.caller.mutation(api.support.threads.updateThreadHandoff, {
			threadId,
			pageUrl: 'https://example.com/fr/app/settings?tab=billing#plan'
		});

		const request = (await agentMessages(t, threadId)).find(
			(message) => message.message?.role === 'user'
		);
		expect(await messageContexts(t)).toEqual([
			{
				threadId,
				messageId: request?._id,
				pageUrl: '/fr/app/settings',
				createdAt: expect.any(Number)
			}
		]);
	});

	it('records the build of the requesting tab, also when its route is rejected', async () => {
		const t = harness();
		const { threadId, owner } = await ownedThread(t);
		const build = '1399ac4b8bcef49fc000539465743aa1a24720ce';

		await owner.caller.mutation(api.support.threads.updateThreadHandoff, {
			threadId,
			pageUrl: 'javascript:alert(1)',
			appVersion: build
		});

		const request = (await agentMessages(t, threadId)).find(
			(message) => message.message?.role === 'user'
		);
		expect(await messageContexts(t)).toEqual([
			{ threadId, messageId: request?._id, appVersion: build, createdAt: expect.any(Number) }
		]);
	});

	it('keeps the handoff when the route is invalid or absent', async () => {
		const t = harness();
		const { threadId, owner } = await ownedThread(t);

		await expect(
			owner.caller.mutation(api.support.threads.updateThreadHandoff, {
				threadId,
				pageUrl: 'javascript:alert(1)'
			})
		).resolves.toBe(true);

		expect(await agentMessages(t, threadId)).toHaveLength(2);
		expect(await messageContexts(t)).toEqual([]);
		expect(await supportThreads(t)).toEqual([expect.objectContaining({ isHandedOff: true })]);
	});
});

describe('a closed support ticket for its customer', () => {
	const reason = 'Fixed in the latest release';

	async function closedThread(t: Harness) {
		const owner = await signInAs(t, 'visitor');
		const { threadId } = await owner.caller.mutation(api.support.threads.createThread, {});
		await t.mutation(internal.admin.support.mutations.closeThread, { threadId, reason });
		return { threadId, owner };
	}
	type Closed = Awaited<ReturnType<typeof closedThread>>;

	it('comes back from every query without the reason', async () => {
		const t = harness();
		const { threadId, owner } = await closedThread(t);

		const thread = await owner.caller.query(api.support.threads.getThread, { threadId });
		const threads = await owner.caller.query(api.support.threads.listThreads, {});
		const others = await Promise.all([
			owner.caller.query(api.support.messages.listMessages, {
				threadId,
				paginationOpts: { numItems: 10, cursor: null }
			}),
			owner.caller.query(api.support.readState.unreadAdminReplyCount, {}),
			owner.caller.query(api.support.threads.getAdminAvatars, {})
		]);

		expect(thread.status).toBe('archived');
		expect(threads.page.map(({ _id, status }) => ({ _id, status }))).toEqual([
			{ _id: threadId, status: 'archived' }
		]);
		expect(JSON.stringify([thread, threads, others])).not.toContain(reason);
	});

	it.each([
		{
			event: 'the customer writes a message',
			reach: (_t: Harness, { threadId, owner }: Closed) =>
				owner.caller.mutation(api.support.messages.sendMessage, { threadId, prompt: 'Hello' })
		},
		{
			event: 'the customer asks for the team',
			reach: (_t: Harness, { threadId, owner }: Closed) =>
				owner.caller.mutation(api.support.threads.updateThreadHandoff, { threadId })
		},
		{
			event: 'the AI hands it to the team',
			reach: (t: Harness, { threadId }: Closed) =>
				t.mutation(internal.support.handoff.internalSetHandoff, { threadId })
		}
	])('opens again without the reason when $event', async ({ reach }) => {
		const t = harness();
		const closed = await closedThread(t);

		await reach(t, closed);

		const [thread] = await supportThreads(t);
		expect(thread).toMatchObject({ status: 'open', awaitingAdminResponse: true });
		expect(thread).not.toHaveProperty('closeReason');
	});
});
