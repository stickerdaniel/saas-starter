// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest } from 'convex-test';
import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components, internal } from '../../convex/_generated/api';
import type { Doc } from '../../convex/_generated/dataModel';
import schema from '../../convex/schema';
import authSchema from '../../convex-components/betterAuth/schema';
import { preloadComponent } from '../convexComponents.fixtures';
import { convexModules, preloadModules } from '../convexTest.modules';
import { signInAs } from '../sessions.fixtures';
import { SUPPORT_ERROR_CODES, createSupportError } from './errors';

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

const signIn = (t: Harness, email = 'ada@example.com') => signInAs(t, 'account', email);

const visitor = (t: Harness) => signInAs(t, 'visitor');

async function refusal(call: Promise<unknown>) {
	const error = await call.then(
		() => undefined,
		(reason: unknown) => reason
	);
	if (!(error instanceof ConvexError)) throw new Error(`Expected a ConvexError, got ${error}`);
	return error.data;
}

const seedThread = (t: Harness, fields: Partial<Doc<'supportThreads'>> = {}) =>
	t.run(async (ctx) => {
		const userId = fields.userId ?? 'anon_owner';
		const { _id: threadId } = await ctx.runMutation(components.agent.threads.createThread, {
			userId
		});
		await ctx.db.insert('supportThreads', {
			threadId,
			userId,
			status: 'open',
			createdAt: 1,
			updatedAt: 2,
			...fields
		});
		return threadId;
	});

const threads = (t: Harness) => t.run((ctx) => ctx.db.query('supportThreads').take(100));

const agentOwner = (t: Harness, threadId: string) =>
	t.run(async (ctx) => {
		const thread = await ctx.runQuery(components.agent.threads.getThread, { threadId });
		return thread?.userId;
	});

const { claimLegacyThreads } = api.support.migration;
const { linkVisitor } = internal.support.migration;

const MOVE_BATCH = 1_000;
const LATE_WRITE_WINDOW_MS = 30 * 60 * 1000;

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});

afterEach(() => {
	vi.useRealTimers();
});

const runScheduled = (t: Harness) => t.finishAllScheduledFunctions(vi.runAllTimers);

const addOwners = (t: Harness, ownerId: string, fileIds: readonly string[]) =>
	t.run(async (ctx) => {
		for (const fileId of fileIds) await ctx.db.insert('fileOwners', { fileId, ownerId });
	});

const ownedBy = (t: Harness, ownerId: string) =>
	t.run(async (ctx) =>
		(
			await ctx.db
				.query('fileOwners')
				.withIndex('by_ownerId', (q) => q.eq('ownerId', ownerId))
				.take(2_000)
		)
			.map((row) => row.fileId)
			.sort()
	);

const fileIdsNumbered = (count: number) =>
	Array.from({ length: count }, (_, index) => `file_${String(index).padStart(4, '0')}`);

async function storeDraftFile(t: Harness) {
	const storageId = await t.run((ctx) =>
		ctx.storage.store(new Blob(['draft'], { type: 'text/plain' }))
	);
	const { fileId } = await t.mutation(components.agent.files.addFile, {
		storageId,
		hash: 'draft',
		filename: 'draft.txt',
		mediaType: 'text/plain'
	});
	return fileId;
}

describe('legacy thread claim access', () => {
	it('refuses a caller without session before checking the legacy id', async () => {
		const t = harness();
		await seedThread(t);
		const before = await threads(t);

		for (const legacyUserId of ['anon_owner', 'visitor_1']) {
			expect(await refusal(t.mutation(claimLegacyThreads, { legacyUserId }))).toEqual(
				createSupportError(SUPPORT_ERROR_CODES.authenticationRequired).data
			);
		}
		expect(await threads(t)).toEqual(before);
	});

	it('refuses an id without the anonymous prefix', async () => {
		const t = harness();
		const { caller } = await visitor(t);
		await seedThread(t, { userId: 'visitor_1' });
		const before = await threads(t);

		expect(
			await refusal(caller.mutation(claimLegacyThreads, { legacyUserId: 'visitor_1' }))
		).toEqual(createSupportError(SUPPORT_ERROR_CODES.anonymousUserInvalid).data);
		expect(await threads(t)).toEqual(before);
	});

	it('refuses a legacy id without threads or files', async () => {
		const t = harness();
		const { caller } = await visitor(t);

		expect(
			await refusal(caller.mutation(claimLegacyThreads, { legacyUserId: 'anon_owner' }))
		).toEqual(createSupportError(SUPPORT_ERROR_CODES.anonymousUserInvalid).data);
	});

	it('moves the legacy threads to the visitor and drops the warm one', async () => {
		const t = harness();
		const { userId, caller } = await visitor(t);
		const ticket = await seedThread(t, { title: 'Billing', notificationEmail: 'ada@example.com' });
		await seedThread(t, { isWarm: true });
		const foreign = await seedThread(t, { userId: 'anon_other' });

		await expect(
			caller.mutation(claimLegacyThreads, { legacyUserId: 'anon_owner' })
		).resolves.toEqual({ migratedCount: 1 });

		const rows = await threads(t);
		expect(rows).toHaveLength(2);
		const claimed = rows.find((row) => row.threadId === ticket);
		expect(claimed).toMatchObject({ userId, notificationEmail: 'ada@example.com' });
		expect(claimed).not.toHaveProperty('userEmail');
		expect(rows.find((row) => row.threadId === foreign)).toMatchObject({
			userId: 'anon_other',
			updatedAt: 2
		});
		expect(await agentOwner(t, ticket)).toBe(userId);
		expect(await agentOwner(t, foreign)).toBe('anon_other');
	});

	it('moves the legacy threads to a signed-in account with its profile', async () => {
		const t = harness();
		const { userId, caller } = await signIn(t);
		const ticket = await seedThread(t, { title: 'Billing' });

		await expect(
			caller.mutation(claimLegacyThreads, { legacyUserId: 'anon_owner' })
		).resolves.toEqual({ migratedCount: 1 });

		expect((await threads(t)).find((row) => row.threadId === ticket)).toMatchObject({
			userId,
			userName: 'Ada',
			userEmail: 'ada@example.com'
		});
		expect(await agentOwner(t, ticket)).toBe(userId);
	});
});

describe('visitor link', () => {
	it('moves the visitor threads and files to the account with its profile', async () => {
		const t = harness();
		const owner = await visitor(t);
		const { userId } = await signIn(t);
		const ticket = await seedThread(t, {
			userId: owner.userId,
			title: 'Billing',
			summary: 'Upgrade issue',
			lastMessage: 'Visitor message'
		});
		const kept = await seedThread(t, {
			userId: owner.userId,
			notificationEmail: 'custom@example.com'
		});
		await addOwners(t, owner.userId, ['file_1']);
		const start = Date.now();

		await expect(
			t.mutation(linkVisitor, { visitorId: owner.userId, accountId: userId })
		).resolves.toEqual({ migratedCount: 2 });

		const rows = await threads(t);
		expect(rows.find((row) => row.threadId === ticket)).toMatchObject({
			userId,
			userName: 'Ada',
			userEmail: 'ada@example.com',
			searchText: 'billing | upgrade issue | visitor message | ada | ada@example.com',
			notificationEmail: 'ada@example.com'
		});
		expect(rows.find((row) => row.threadId === ticket)?.updatedAt).toBeGreaterThanOrEqual(start);
		expect(rows.find((row) => row.threadId === kept)).toMatchObject({
			userId,
			notificationEmail: 'custom@example.com'
		});
		expect(await agentOwner(t, ticket)).toBe(userId);
		expect(await ownedBy(t, userId)).toEqual(['file_1']);
		expect(await ownedBy(t, owner.userId)).toEqual([]);
	});

	it('moves a file and a thread the visitor records after the link', async () => {
		const t = harness();
		const owner = await visitor(t);
		const { userId } = await signIn(t);
		await t.mutation(linkVisitor, { visitorId: owner.userId, accountId: userId });
		await addOwners(t, owner.userId, ['file_late']);
		const late = await seedThread(t, { userId: owner.userId });

		await vi.advanceTimersByTimeAsync(LATE_WRITE_WINDOW_MS - 1_000);
		await t.finishInProgressScheduledFunctions();
		expect(await ownedBy(t, owner.userId)).toEqual(['file_late']);
		await vi.advanceTimersByTimeAsync(2_000);
		await t.finishInProgressScheduledFunctions();

		expect(await ownedBy(t, userId)).toEqual(['file_late']);
		expect((await threads(t)).find((row) => row.threadId === late)).toMatchObject({
			userId,
			userEmail: 'ada@example.com'
		});
	});

	it('keeps a visitor history that is still moving for the first account', async () => {
		const t = harness();
		const owner = await visitor(t);
		const first = await signIn(t, 'ada@example.com');
		const second = await signIn(t, 'eve@example.com');
		const fileIds = fileIdsNumbered(MOVE_BATCH + 1);
		await addOwners(t, owner.userId, fileIds);

		await t.mutation(linkVisitor, { visitorId: owner.userId, accountId: first.userId });
		await t.mutation(linkVisitor, { visitorId: owner.userId, accountId: second.userId });
		await runScheduled(t);

		expect(await ownedBy(t, first.userId)).toEqual(fileIds);
		expect(await ownedBy(t, second.userId)).toEqual([]);
	}, 30_000);

	it('takes the admin notes along from the legacy id through the visitor to the account', async () => {
		const t = harness();
		const owner = await visitor(t);
		const { userId } = await signIn(t);
		await seedThread(t);
		const note = (forUserId: string, content: string) =>
			t.run((ctx) =>
				ctx.db.insert('internalUserNotes', {
					userId: forUserId,
					adminUserId: 'admin_1',
					content,
					createdAt: 1
				})
			);
		await note('anon_owner', 'Asked about billing');
		await note(owner.userId, 'Sent an invoice');
		await note('anon_other', 'Someone else');

		await owner.caller.mutation(claimLegacyThreads, { legacyUserId: 'anon_owner' });
		await t.mutation(linkVisitor, { visitorId: owner.userId, accountId: userId });

		const notes = await t.run((ctx) => ctx.db.query('internalUserNotes').take(10));
		expect(
			notes.map((row) => [row.userId, row.content]).sort(([, a], [, b]) => a.localeCompare(b))
		).toEqual([
			[userId, 'Asked about billing'],
			[userId, 'Sent an invoice'],
			['anon_other', 'Someone else']
		]);
	});
});

describe('legacy file owner claim', () => {
	it('moves every owner row with the threads, so the visitor sends an old draft file', async () => {
		const t = harness();
		const { userId, caller } = await visitor(t);
		const ticket = await seedThread(t);
		const draft = await storeDraftFile(t);
		await addOwners(t, 'anon_owner', [draft]);
		const newer = fileIdsNumbered(100);
		await addOwners(t, 'anon_owner', newer);
		await addOwners(t, 'anon_other', ['file_other']);

		await expect(
			caller.mutation(claimLegacyThreads, { legacyUserId: 'anon_owner' })
		).resolves.toEqual({ migratedCount: 1 });

		expect(await ownedBy(t, 'anon_owner')).toEqual([]);
		expect(await ownedBy(t, userId)).toEqual([...newer, draft].sort());
		expect(await ownedBy(t, 'anon_other')).toEqual(['file_other']);
		expect(await agentOwner(t, ticket)).toBe(userId);
		await expect(
			caller.mutation(api.support.messages.sendMessage, {
				threadId: ticket,
				prompt: 'My draft',
				fileIds: [draft]
			})
		).resolves.toEqual({ messageId: expect.any(String) });
	});

	it('keeps one row for a file the visitor already owns', async () => {
		const t = harness();
		const { userId, caller } = await visitor(t);
		await addOwners(t, 'anon_owner', ['file_shared', 'file_new']);
		await addOwners(t, userId, ['file_shared']);

		await caller.mutation(claimLegacyThreads, { legacyUserId: 'anon_owner' });

		expect(await ownedBy(t, userId)).toEqual(['file_new', 'file_shared']);
		expect(await ownedBy(t, 'anon_owner')).toEqual([]);
	});

	it('moves the threads and every owner row past one batch', async () => {
		const t = harness();
		const { userId, caller } = await visitor(t);
		const ticket = await seedThread(t);
		const fileIds = fileIdsNumbered(MOVE_BATCH + 1);
		await addOwners(t, 'anon_owner', fileIds);

		await expect(
			caller.mutation(claimLegacyThreads, { legacyUserId: 'anon_owner' })
		).resolves.toEqual({ migratedCount: 1 });
		expect(await agentOwner(t, ticket)).toBe(userId);
		await runScheduled(t);

		expect(await ownedBy(t, userId)).toEqual(fileIds);
		expect(await ownedBy(t, 'anon_owner')).toEqual([]);
	}, 30_000);

	it('keeps a history that is still moving for its first claimant', async () => {
		const t = harness();
		const first = await visitor(t);
		const second = await signIn(t);
		const fileIds = fileIdsNumbered(MOVE_BATCH + 1);
		await addOwners(t, 'anon_owner', fileIds);

		await first.caller.mutation(claimLegacyThreads, { legacyUserId: 'anon_owner' });
		expect(
			await refusal(second.caller.mutation(claimLegacyThreads, { legacyUserId: 'anon_owner' }))
		).toEqual(createSupportError(SUPPORT_ERROR_CODES.anonymousUserInvalid).data);
		await runScheduled(t);

		expect(await ownedBy(t, first.userId)).toEqual(fileIds);
		expect(await ownedBy(t, second.userId)).toEqual([]);
	}, 30_000);
});
