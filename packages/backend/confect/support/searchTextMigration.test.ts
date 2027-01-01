// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { internal } from '../../convex/_generated/api';
import { harness, type Harness } from '../account/lifecycle.fixtures';

const migration = internal.support.searchTextMigration;

const seed = (t: Harness, count: number) =>
	t.run(async (ctx) => {
		for (let i = 0; i < count; i++) {
			await ctx.db.insert('supportThreads', {
				threadId: `thread_${i}`,
				userId: 'visitor',
				status: 'open',
				isHandedOff: true,
				awaitingAdminResponse: true,
				createdAt: 1,
				updatedAt: 2,
				title: 'Refund',
				notificationEmail: `visitor${i}@example.com`,
				searchText: 'refund'
			});
		}
	});

const searchTexts = (t: Harness) =>
	t.run(async (ctx) =>
		(await ctx.db.query('supportThreads').take(1000)).map(({ searchText }) => searchText)
	);

const rebuilt = (count: number) =>
	Array.from({ length: count }, (_, i) => `refund | visitor${i}@example.com`);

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

describe('support/searchTextMigration', () => {
	it('completes at once on a deployment without tickets', async () => {
		const t = harness();

		await expect(t.mutation(migration.start, {})).resolves.toEqual({
			version: 1,
			status: 'complete',
			processed: 0
		});
		expect(await pendingJobs(t)).toEqual([]);
	});

	it('adds the left address to every ticket over several pages, once', async () => {
		const t = harness({ transactionLimits: true });
		await seed(t, 205);

		await expect(t.mutation(migration.start, {})).resolves.toMatchObject({ status: 'running' });
		await drain(t);

		expect(await searchTexts(t)).toEqual(rebuilt(205));
		await expect(t.query(migration.status, {})).resolves.toEqual({
			version: 1,
			status: 'complete',
			processed: 205
		});
		await t.mutation(migration.start, {});
		expect(await pendingJobs(t)).toEqual([]);
	}, 60_000);

	it('goes on after a lost page and runs one job for two starts', async () => {
		const t = harness();
		await seed(t, 2);
		await t.mutation(migration.start, {});
		const [lost] = await pendingJobs(t);
		await t.run((ctx) => ctx.scheduler.cancel(lost!._id));

		await t.mutation(migration.start, {});
		await t.mutation(migration.start, {});

		expect(await pendingJobs(t)).toHaveLength(1);
		await drain(t);
		expect(await searchTexts(t)).toEqual(rebuilt(2));
	});
});
