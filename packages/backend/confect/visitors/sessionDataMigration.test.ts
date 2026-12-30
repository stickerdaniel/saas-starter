// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { components, internal } from '../../convex/_generated/api';
import { createUser, harness, type Harness } from '../account/lifecycle.fixtures';

const migration = internal.visitors.sessionDataMigration;
const REQUEST_DATA = { ipAddress: '203.0.113.7', userAgent: 'Old Browser/1.0' };
const CLEARED = { ipAddress: null, userAgent: null };
const VISIT = { createdAt: 1_000, updatedAt: 2_000, expiresAt: 3_000 };

const createSession = (t: Harness, userId: string) =>
	t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'session',
			data: { userId, token: crypto.randomUUID(), ...VISIT, ...REQUEST_DATA }
		}
	});

async function users(t: Harness, count: number, isAnonymous: boolean) {
	const ids: string[] = [];
	for (let i = 0; i < count; i++) {
		const { id } = await createUser(t, { isAnonymous });
		await createSession(t, id);
		ids.push(id);
	}
	return ids;
}

async function sessionsOf(t: Harness, ids: readonly string[]) {
	const { page } = await t.query(components.betterAuth.adapter.findMany, {
		model: 'session',
		paginationOpts: { cursor: null, numItems: 1000 }
	});
	return (page as Array<Record<string, unknown>>)
		.filter(({ userId }) => ids.includes(userId as string))
		.map(({ ipAddress, userAgent, updatedAt }) => ({ ipAddress, userAgent, updatedAt }));
}

const rows = (count: number, data: object) =>
	Array.from({ length: count }, () => ({ ...data, updatedAt: VISIT.updatedAt }));

const drain = (t: Harness) => t.finishAllScheduledFunctions(vi.runAllTimers);

const pendingJobs = (t: Harness) =>
	t.run(async (ctx) =>
		(await ctx.db.system.query('_scheduled_functions').collect()).filter(
			({ state }) => state.kind === 'pending'
		)
	);

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('visitors/sessionDataMigration', () => {
	it('completes at once on a deployment without visitors', async () => {
		const t = harness();
		await users(t, 1, false);

		await expect(t.mutation(migration.start, {})).resolves.toEqual({
			version: 1,
			status: 'complete',
			processed: 0
		});
		expect(await pendingJobs(t)).toEqual([]);
	});

	it('clears the request data of every visitor over several pages and of no account', async () => {
		const t = harness({ transactionLimits: true });
		const accounts = await users(t, 3, false);
		const visitors = await users(t, 205, true);

		await expect(t.mutation(migration.start, {})).resolves.toMatchObject({ status: 'running' });
		await drain(t);

		await expect(t.query(migration.status, {})).resolves.toEqual({
			version: 1,
			status: 'complete',
			processed: 205
		});
		expect(await sessionsOf(t, visitors)).toEqual(rows(205, CLEARED));
		expect(await sessionsOf(t, accounts)).toEqual(rows(3, REQUEST_DATA));
	}, 60_000);

	it('clears every session of a visitor with more sessions than one batch', async () => {
		const t = harness({ transactionLimits: true });
		const visitors = await users(t, 1, true);
		for (let i = 0; i < 104; i++) await createSession(t, visitors[0]!);

		await t.mutation(migration.start, {});
		await drain(t);

		expect(await sessionsOf(t, visitors)).toEqual(rows(105, CLEARED));
	}, 60_000);

	it('changes nothing when it starts again after completion', async () => {
		const t = harness();
		const accounts = await users(t, 1, false);
		const visitors = await users(t, 2, true);
		await t.mutation(migration.start, {});
		await drain(t);

		await expect(t.mutation(migration.start, {})).resolves.toEqual({
			version: 1,
			status: 'complete',
			processed: 2
		});

		expect(await pendingJobs(t)).toEqual([]);
		expect(await sessionsOf(t, visitors)).toEqual(rows(2, CLEARED));
		expect(await sessionsOf(t, accounts)).toEqual(rows(1, REQUEST_DATA));
	});

	it('ignores a page whose cursor the run has already left', async () => {
		const t = harness();
		const visitors = await users(t, 2, true);
		await t.mutation(migration.start, {});
		const id = await t.run(
			async (ctx) => (await ctx.db.query('visitorSessionDataMigration').unique())!._id
		);

		await t.mutation(migration.runPage, { id, cursor: 'left' });

		expect(await sessionsOf(t, visitors)).toEqual(rows(2, REQUEST_DATA));
		await drain(t);
		expect(await sessionsOf(t, visitors)).toEqual(rows(2, CLEARED));
	});

	it('goes on after a lost page and runs one job for two starts', async () => {
		const t = harness();
		const visitors = await users(t, 2, true);
		await t.mutation(migration.start, {});
		const [lost] = await pendingJobs(t);
		await t.run((ctx) => ctx.scheduler.cancel(lost!._id));

		await t.mutation(migration.start, {});
		await t.mutation(migration.start, {});

		expect(await pendingJobs(t)).toHaveLength(1);
		await drain(t);
		expect(await sessionsOf(t, visitors)).toEqual(rows(2, CLEARED));
	});
});
