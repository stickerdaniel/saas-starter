// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest } from 'convex-test';
import { createFunctionHandle, type FunctionArgs, type FunctionReturnType } from 'convex/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { components, internal } from '../../convex/_generated/api';
import schema from '../../convex/schema';
import authSchema from '../../convex-components/betterAuth/schema';
import { convexModules, preloadModules } from '../convexTest.modules';

const betterAuthModules = await preloadModules(
	import.meta.glob('../../convex-components/betterAuth/**/*.ts')
);

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const harness = () => {
	const t = convexTest(schema, convexModules);
	t.registerComponent('betterAuth', authSchema, betterAuthModules);
	return t;
};
type Harness = ReturnType<typeof harness>;
type Model = FunctionArgs<typeof components.betterAuth.adapter.findMany>['model'];
type Page = FunctionReturnType<typeof components.betterAuth.adapter.findMany>;

const documentId = (document: unknown) => (document as { _id: string })._id;

async function createUser(t: Harness, isAnonymous: boolean, ageMs: number) {
	const at = Date.now() - ageMs;
	const userId = documentId(
		await t.mutation(components.betterAuth.adapter.create, {
			input: {
				model: 'user',
				data: {
					name: isAnonymous ? 'Anonymous' : 'Ada',
					email: `${crypto.randomUUID()}@example.test`,
					emailVerified: false,
					isAnonymous,
					createdAt: at,
					updatedAt: at
				}
			}
		})
	);
	await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'session',
			data: {
				userId,
				token: crypto.randomUUID(),
				expiresAt: Date.now() + 7 * DAY,
				createdAt: at,
				updatedAt: at
			}
		}
	});
	return userId;
}

const rows = async (t: Harness, model: Model) => {
	const found: Array<Record<string, unknown>> = [];
	let cursor: string | null = null;
	for (;;) {
		const result: Page = await t.query(components.betterAuth.adapter.findMany, {
			model,
			paginationOpts: { cursor, numItems: 200 }
		});
		found.push(...result.page);
		if (result.isDone) return found;
		cursor = result.continueCursor;
	}
};

const userIds = async (t: Harness) => (await rows(t, 'user')).map((user) => user._id).sort();

const sessionOwners = async (t: Harness) =>
	(await rows(t, 'session')).map((session) => session.userId).sort();

const addThread = (t: Harness, userId: string, isWarm?: boolean) =>
	t.run((ctx) =>
		ctx.db.insert('supportThreads', {
			threadId: crypto.randomUUID(),
			userId,
			status: 'open',
			createdAt: 1,
			updatedAt: 1,
			isWarm
		})
	);

const run = async (t: Harness) => {
	const result = await t.mutation(internal.visitors.cleanup.deleteStaleVisitors, {});
	await t.finishAllScheduledFunctions(vi.runAllTimers);
	return result;
};

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('deleteStaleVisitors', () => {
	it('deletes stale visitors without support history and their sessions', async () => {
		const t = harness();
		await createUser(t, true, 8 * DAY);
		const warmOnly = await createUser(t, true, 8 * DAY);
		await addThread(t, warmOnly, true);
		const young = await createUser(t, true, 6 * DAY);
		const account = await createUser(t, false, 30 * DAY);

		await expect(run(t)).resolves.toEqual({ deleted: 2, kept: 0 });

		expect(await userIds(t)).toEqual([account, young].sort());
		expect(await sessionOwners(t)).toEqual([account, young].sort());
	});

	it('keeps a stale visitor that owns a used thread, a file or a note', async () => {
		const t = harness();
		const withThread = await createUser(t, true, 8 * DAY);
		await addThread(t, withThread);
		const withUsedAndWarm = await createUser(t, true, 8 * DAY);
		await addThread(t, withUsedAndWarm, false);
		await addThread(t, withUsedAndWarm, true);
		const withFile = await createUser(t, true, 8 * DAY);
		await t.run((ctx) => ctx.db.insert('fileOwners', { fileId: 'file', ownerId: withFile }));
		const withNote = await createUser(t, true, 8 * DAY);
		await t.run((ctx) =>
			ctx.db.insert('internalUserNotes', {
				userId: withNote,
				adminUserId: 'admin',
				content: 'Called back',
				createdAt: 1
			})
		);

		await expect(run(t)).resolves.toEqual({ deleted: 0, kept: 4 });
		expect(await userIds(t)).toEqual([withThread, withUsedAndWarm, withFile, withNote].sort());
	});

	it('deletes a visitor that turns stale after an earlier run', async () => {
		const t = harness();
		await createUser(t, true, 8 * DAY);
		const later = await createUser(t, true, 2 * HOUR);
		await run(t);
		expect(await userIds(t)).toEqual([later]);

		vi.setSystemTime(Date.now() + 7 * DAY);
		await expect(run(t)).resolves.toEqual({ deleted: 1, kept: 0 });
		expect(await userIds(t)).toEqual([]);
	});

	it('deletes a kept visitor once sign-in moved its history to an account', async () => {
		const t = harness();
		const visitor = await createUser(t, true, 8 * DAY);
		await t.run((ctx) => ctx.db.insert('fileOwners', { fileId: 'file', ownerId: visitor }));
		const account = await createUser(t, false, 8 * DAY);
		await createUser(t, true, 7 * DAY + HOUR);
		await expect(run(t)).resolves.toEqual({ deleted: 1, kept: 1 });

		await t.mutation(internal.support.migration.linkVisitor, {
			visitorId: visitor,
			accountId: account
		});
		vi.setSystemTime(Date.now() + 7 * DAY + HOUR);

		await expect(run(t)).resolves.toEqual({ deleted: 1, kept: 0 });
		expect(await userIds(t)).toEqual([account]);
	});

	it('keeps a visitor until its refreshed session has expired', async () => {
		const t = harness();
		const visitor = await createUser(t, true, 8 * DAY);
		const onUpdateHandle = await t.run(() => createFunctionHandle(internal.auth.onUpdate));
		await t.mutation(components.betterAuth.adapter.updateOne, {
			input: {
				model: 'session',
				where: [{ field: 'userId', operator: 'eq', value: visitor }],
				update: { updatedAt: Date.now() - DAY, expiresAt: Date.now() + 6 * DAY }
			},
			onUpdateHandle
		});

		await expect(run(t)).resolves.toEqual({ deleted: 0, kept: 0 });
		vi.setSystemTime(Date.now() + 6 * DAY + HOUR);
		await expect(run(t)).resolves.toEqual({ deleted: 1, kept: 0 });
	});

	it('continues past one page in later transactions', async () => {
		const t = harness();
		for (let i = 0; i < 101; i++) await createUser(t, true, 8 * DAY);

		await run(t);

		expect(await userIds(t)).toEqual([]);
	});

	it('writes nothing when no visitor is stale', async () => {
		const t = harness();
		await createUser(t, true, HOUR);

		await expect(run(t)).resolves.toEqual({ deleted: 0, kept: 0 });
		expect(await t.run((ctx) => ctx.db.query('visitorCleanup').first())).toBeNull();
	});
});
