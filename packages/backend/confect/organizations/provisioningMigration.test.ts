// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { components, internal } from '../../convex/_generated/api';
import { closeAccount, createUser, harness, type Harness } from '../account/lifecycle.fixtures';

const hooks = vi.hoisted(() => ({ created: 0, failFor: null as string | null }));

vi.mock('./hooks', () => ({
	organizationHooks: () => ({
		afterCreateOrganization: async ({ member }: { member: { userId: string } }) => {
			if (member.userId === hooks.failFor) throw new Error('afterCreateOrganization failed');
			hooks.created++;
		}
	})
}));

const MAX_SCHEDULER_ITERATIONS = 40;
const MIGRATION_TIMEOUT_MS = 120_000;
const migration = internal.organizations.provisioningMigration;

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	hooks.created = 0;
	hooks.failFor = null;
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

async function accounts(t: Harness, count: number) {
	const ids: string[] = [];
	for (let i = 0; i < count; i++) ids.push((await createUser(t)).id);
	return ids;
}

const total = async (t: Harness, model: 'organization' | 'member') =>
	(
		await t.query(components.betterAuth.adapter.findMany, {
			model,
			paginationOpts: { cursor: null, numItems: 1000 }
		})
	).page.length;

const memberless = async (t: Harness, ids: readonly string[]) => {
	const members = await t.query(components.betterAuth.adapter.findMany, {
		model: 'member',
		paginationOpts: { cursor: null, numItems: 1000 }
	});
	const owners = new Set(members.page.map((member: { userId: string }) => member.userId));
	return ids.filter((id) => !owners.has(id));
};

const drain = (t: Harness) =>
	t.finishAllScheduledFunctions(vi.runAllTimers, MAX_SCHEDULER_ITERATIONS);

describe('organizations/provisioningMigration', () => {
	it('completes at once on a deployment without accounts', async () => {
		const t = harness();
		await expect(t.mutation(migration.start, {})).resolves.toEqual({
			version: 1,
			status: 'complete',
			processed: 0
		});
		expect(await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect())).toEqual([]);
	});

	it(
		'gives every account an organization, closed accounts included',
		async () => {
			const t = harness();
			const ids = await accounts(t, 250);
			for (const id of ids.slice(0, 50)) await closeAccount(t, id);
			await createUser(t, { isAnonymous: true });
			await expect(t.query(migration.status, {})).resolves.toBeNull();
			await expect(t.mutation(migration.start, {})).resolves.toEqual({
				version: 1,
				status: 'running',
				processed: 0
			});
			await drain(t);
			await expect(t.query(migration.status, {})).resolves.toEqual({
				version: 1,
				status: 'complete',
				processed: 251
			});
			expect(await total(t, 'organization')).toBe(250);
			expect(await memberless(t, ids)).toEqual([]);
			expect(hooks.created).toBe(250);

			await expect(t.mutation(migration.start, {})).resolves.toEqual({
				version: 1,
				status: 'complete',
				processed: 251
			});
			await drain(t);
			expect(await total(t, 'organization')).toBe(250);
			expect(hooks.created).toBe(250);
		},
		MIGRATION_TIMEOUT_MS
	);

	it(
		'finishes when a hundred profile images exceed the read limit of one page',
		async () => {
			const t = harness({ transactionLimits: true });
			const image = `data:image/png;base64,${'A'.repeat(220_000)}`;
			for (let i = 0; i < 100; i++) await createUser(t, { image });
			await t.mutation(migration.start, {});
			await t.finishAllScheduledFunctions(vi.runAllTimers, 100);
			await expect(t.query(migration.status, {})).resolves.toEqual({
				version: 1,
				status: 'complete',
				processed: 100
			});
			expect(await total(t, 'organization')).toBe(100);
		},
		MIGRATION_TIMEOUT_MS
	);

	it(
		'keeps the committed cursor of a failed page and resumes from it',
		async () => {
			const t = harness();
			const ids = await accounts(t, 250);
			hooks.failFor = ids[150];
			await t.mutation(migration.start, {});
			await drain(t);
			await expect(t.query(migration.status, {})).resolves.toEqual({
				version: 1,
				status: 'running',
				processed: 150
			});
			expect(await total(t, 'organization')).toBe(150);

			hooks.failFor = null;
			await t.mutation(migration.start, {});
			await t.mutation(migration.start, {});
			await drain(t);
			await expect(t.query(migration.status, {})).resolves.toEqual({
				version: 1,
				status: 'complete',
				processed: 250
			});
			expect(await total(t, 'organization')).toBe(250);
			expect(await total(t, 'member')).toBe(250);
			expect(await memberless(t, ids)).toEqual([]);
		},
		MIGRATION_TIMEOUT_MS
	);
});
