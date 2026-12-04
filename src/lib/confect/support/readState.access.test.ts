// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest } from 'convex-test';
import { ConvexError } from 'convex/values';
import { describe, expect, it } from 'vitest';
import { api } from '../../convex/_generated/api';
import type { Doc } from '../../convex/_generated/dataModel';
import schema from '../../convex/schema';
import authSchema from '../../convex-components/betterAuth/schema';
import { convexModules, preloadModules } from '../convexTest.modules';
import { signInAs } from '../sessions.fixtures';
import { SUPPORT_ERROR_CODES, createSupportError } from './errors';

const betterAuthModules = await preloadModules(
	import.meta.glob('../../convex-components/betterAuth/**/*.ts')
);

const harness = () => {
	const t = convexTest(schema, convexModules);
	t.registerComponent('betterAuth', authSchema, betterAuthModules);
	return t;
};
type Harness = ReturnType<typeof harness>;

const signIn = (t: Harness) => signInAs(t, 'account', 'ada@example.com');

async function refusal(call: Promise<unknown>) {
	const error = await call.then(
		() => undefined,
		(reason: unknown) => reason
	);
	if (!(error instanceof ConvexError)) throw new Error(`Expected a ConvexError, got ${error}`);
	return error.data;
}

const seedThread = (t: Harness, fields: Partial<Doc<'supportThreads'>> = {}) =>
	t.run((ctx) =>
		ctx.db.insert('supportThreads', {
			threadId: 'thread_1',
			userId: 'anon_owner',
			status: 'open',
			createdAt: 1,
			updatedAt: 2,
			lastAdminReplyAt: 50,
			lastAdminReplyMessageId: 'message_a',
			hasUnreadAdminReply: true,
			unreadAdminReplyCount: 2,
			...fields
		})
	);

const threads = (t: Harness) => t.run((ctx) => ctx.db.query('supportThreads').take(100));

const { readState } = api.support;

const markRead = (readThroughMessageId = 'message_a') => ({
	threadId: 'thread_1',
	readThroughMessageId
});

async function ownedThread(t: Harness, fields: Partial<Doc<'supportThreads'>> = {}) {
	const owner = await signInAs(t, 'visitor');
	await seedThread(t, { userId: owner.userId, ...fields });
	return owner;
}

describe('support read state access', () => {
	it('refuses an unknown thread before checking the owner', async () => {
		const t = harness();
		const owner = await ownedThread(t, { threadId: 'thread_other' });
		const before = await threads(t);

		for (const caller of [t, owner.caller]) {
			expect(await refusal(caller.mutation(readState.markThreadRead, markRead()))).toEqual(
				createSupportError(SUPPORT_ERROR_CODES.threadNotFound).data
			);
		}
		expect(await threads(t)).toEqual(before);
	});

	it('refuses a caller without session on an existing thread without writing', async () => {
		const t = harness();
		await ownedThread(t);
		const before = await threads(t);

		expect(await refusal(t.mutation(readState.markThreadRead, markRead()))).toEqual(
			createSupportError(SUPPORT_ERROR_CODES.authenticationRequired).data
		);
		expect(await threads(t)).toEqual(before);
	});

	it('refuses another owner without writing', async () => {
		const t = harness();
		await ownedThread(t);
		const visitor = await signInAs(t, 'visitor');
		const { caller } = await signIn(t);
		const before = await threads(t);

		for (const other of [visitor.caller, caller]) {
			expect(await refusal(other.mutation(readState.markThreadRead, markRead()))).toEqual(
				createSupportError(SUPPORT_ERROR_CODES.threadForbidden).data
			);
		}
		expect(await threads(t)).toEqual(before);
	});

	it('records the read timestamp without reordering the thread', async () => {
		const t = harness();
		const owner = await ownedThread(t);
		const start = Date.now();

		await expect(owner.caller.mutation(readState.markThreadRead, markRead())).resolves.toBeNull();

		const [thread] = await threads(t);
		expect(thread).toMatchObject({
			hasUnreadAdminReply: false,
			unreadAdminReplyCount: 0,
			updatedAt: 2
		});
		expect(thread?.userReadAt).toBeGreaterThanOrEqual(start);
		expect(thread?.userReadAt).toBeLessThanOrEqual(Date.now());
	});

	it('marks a signed-in owner thread read', async () => {
		const t = harness();
		const { userId, caller } = await signIn(t);
		await seedThread(t, { userId });

		await expect(caller.mutation(readState.markThreadRead, markRead())).resolves.toBeNull();

		expect(await threads(t)).toMatchObject([{ hasUnreadAdminReply: false }]);
	});

	it('keeps a same-millisecond newer reply unread when its message ID differs', async () => {
		const t = harness();
		const owner = await ownedThread(t, {
			lastAdminReplyAt: 100,
			lastAdminReplyMessageId: 'message_b'
		});
		const before = await threads(t);

		await expect(
			owner.caller.mutation(readState.markThreadRead, markRead('message_a'))
		).resolves.toBeNull();
		expect(await threads(t)).toEqual(before);
	});

	it('does not rewrite a receipt that already covers the latest reply', async () => {
		const t = harness();
		const owner = await ownedThread(t, {
			lastAdminReplyAt: 100,
			userReadAt: 101,
			hasUnreadAdminReply: false,
			unreadAdminReplyCount: undefined
		});
		const before = await threads(t);

		await expect(owner.caller.mutation(readState.markThreadRead, markRead())).resolves.toBeNull();
		expect(await threads(t)).toEqual(before);
	});

	it('reads nothing for a caller without session', async () => {
		const t = harness();
		await ownedThread(t);

		await expect(t.query(readState.hasUnreadAdminReply, {})).resolves.toBe(false);
		await expect(t.query(readState.unreadAdminReplyCount, {})).resolves.toBe(0);
	});

	it('reads the unread state of the visitor or signed-in owner', async () => {
		const t = harness();
		const visitor = await ownedThread(t);
		const other = await signInAs(t, 'visitor');
		const { userId, caller } = await signIn(t);
		await seedThread(t, { threadId: 'thread_2', userId, unreadAdminReplyCount: 14 });

		await expect(visitor.caller.query(readState.hasUnreadAdminReply, {})).resolves.toBe(true);
		await expect(visitor.caller.query(readState.unreadAdminReplyCount, {})).resolves.toBe(2);
		await expect(caller.query(readState.hasUnreadAdminReply, {})).resolves.toBe(true);
		await expect(caller.query(readState.unreadAdminReplyCount, {})).resolves.toBe(10);
		await expect(other.caller.query(readState.unreadAdminReplyCount, {})).resolves.toBe(0);
	});
});
