// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components, internal } from '../../convex/_generated/api';
import schema from '../../convex/schema';
import authSchema from '../../convex-components/betterAuth/schema';
import { NotificationToggleFieldSchema } from '../admin/notificationPreferences/schemas';
import { preloadComponent } from '../convexComponents.fixtures';
import { convexModules, preloadModules } from '../convexTest.modules';

vi.mock(import('../passwordHash'), () => ({
	hashPassword: async (password) => `seed-test:${password}`,
	verifyPassword: async ({ hash, password }) => hash === `seed-test:${password}`
}));

const betterAuthModules = await preloadModules(
	import.meta.glob('../../convex-components/betterAuth/**/*.ts')
);
const rateLimiterComponent = await preloadComponent.rateLimiter();

const harness = () => {
	const t = convexTest(schema, convexModules);
	t.registerComponent('betterAuth', authSchema, betterAuthModules);
	rateLimiterComponent.register(t);
	return t;
};
type Harness = ReturnType<typeof harness>;

const findUser = (t: Harness, email: string) =>
	t.query(components.betterAuth.adapter.findOne, {
		model: 'user',
		where: [{ field: 'email', operator: 'eq', value: email }]
	});

const preferences = (t: Harness) =>
	t.run(async (ctx) => await ctx.db.query('adminNotificationPreferences').take(10));

const authDocuments = (t: Harness, model: 'user' | 'account') =>
	t.query(components.betterAuth.adapter.findMany, {
		model,
		paginationOpts: { cursor: null, numItems: 10 }
	});

const seedDocuments = async (t: Harness) => ({
	preferences: await preferences(t),
	users: await authDocuments(t, 'user'),
	accounts: await authDocuments(t, 'account')
});

async function createUser(t: Harness, email: string, role = 'user') {
	const now = Date.now();
	return (await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'user',
			data: {
				name: 'Ada',
				email,
				emailVerified: false,
				role,
				createdAt: now,
				updatedAt: now
			}
		}
	})) as { _id: string };
}

type Seed =
	typeof internal.localDev.ensureSeededAdmin | typeof internal.previewDev.ensurePreviewAdmin;

async function closeBySecondAdmin(t: Harness, userId: string) {
	const closer = await createUser(t, 'closer@example.test', 'admin');
	const now = Date.now();
	const session = (await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'session',
			data: {
				userId: closer._id,
				token: crypto.randomUUID(),
				expiresAt: now + 60 * 60 * 1000,
				createdAt: now,
				updatedAt: now
			}
		}
	})) as { _id: string };
	await expect(
		t
			.withIdentity({ subject: closer._id, sessionId: session._id })
			.action(api.account.closure.closeAccount, { userId })
	).resolves.toEqual({ success: true });
	await t.finishAllScheduledFunctions(vi.runAllTimers);
}

async function expectClosedAdminReplaysUnchanged(t: Harness, seed: Seed, email: string) {
	vi.stubEnv('CAPABILITY_PROFILE', 'local');
	vi.stubEnv('AUTUMN_SECRET_KEY', undefined);
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	await t.mutation(seed, {});
	const { _id } = (await findUser(t, email)) as { _id: string };
	await closeBySecondAdmin(t, _id);
	const before = await seedDocuments(t);
	expect(before.preferences).toEqual([
		expect.objectContaining({ userId: _id, isAdminUser: false })
	]);
	await expect(t.mutation(seed, {})).resolves.toMatchObject({ skipped: true });
	await expect(t.mutation(seed, {})).resolves.toMatchObject({ skipped: true });
	expect(await seedDocuments(t)).toEqual(before);
}

beforeEach(() => {
	vi.stubEnv('SITE_URL', 'https://example.test');
	vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret-test-secret-test-secret');
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
});

describe('localDev:ensureSeededAdmin', () => {
	beforeEach(() => {
		vi.stubEnv('LOCAL_CONVEX_DEV', 'true');
		vi.stubEnv('LOCAL_SEEDED_ADMIN_EMAIL', ' Admin@Local.Dev ');
		vi.stubEnv('LOCAL_SEEDED_ADMIN_PASSWORD', 'Local-Admin-Password-1');
		vi.stubEnv('LOCAL_SEEDED_ADMIN_NAME', 'Local Admin');
	});

	it('creates a verified admin once and then skips', async () => {
		const t = harness();
		await expect(t.mutation(internal.localDev.ensureSeededAdmin, {})).resolves.toEqual({
			created: true,
			updatedRole: false,
			updatedVerification: true,
			skipped: false
		});
		await expect(t.mutation(internal.localDev.ensureSeededAdmin, {})).resolves.toEqual({
			created: false,
			updatedRole: false,
			updatedVerification: false,
			skipped: true
		});

		const user = await findUser(t, 'admin@local.dev');
		expect(user).toMatchObject({ name: 'Local Admin', role: 'admin', emailVerified: true });
		expect(await preferences(t)).toEqual([
			expect.objectContaining({ email: 'admin@local.dev', isAdminUser: true })
		]);
	});

	it('changes no document when replayed after another admin closed the seeded admin', async () => {
		await expectClosedAdminReplaysUnchanged(
			harness(),
			internal.localDev.ensureSeededAdmin,
			'admin@local.dev'
		);
	});

	it('refuses outside a local dev backend and writes nothing', async () => {
		vi.stubEnv('LOCAL_CONVEX_DEV', 'false');
		const t = harness();
		await expect(t.mutation(internal.localDev.ensureSeededAdmin, {})).rejects.toThrow(
			'localDev:ensureSeededAdmin can only run when LOCAL_CONVEX_DEV=true'
		);
		expect(await findUser(t, 'admin@local.dev')).toBeNull();
	});

	it('names a missing seed variable', async () => {
		vi.stubEnv('LOCAL_SEEDED_ADMIN_NAME', ' ');
		const t = harness();
		await expect(t.mutation(internal.localDev.ensureSeededAdmin, {})).rejects.toThrow(
			'Missing required local seed environment variable: LOCAL_SEEDED_ADMIN_NAME'
		);
		expect(await findUser(t, 'admin@local.dev')).toBeNull();
	});
});

describe('previewDev:ensurePreviewAdmin', () => {
	beforeEach(() => {
		vi.stubEnv('LOCAL_CONVEX_DEV', 'false');
		vi.stubEnv('PREVIEW_ADMIN_PASSWORD', 'Preview-Admin-Password-1');
	});

	it('promotes and verifies an existing preview user', async () => {
		const t = harness();
		const { _id } = await createUser(t, 'admin@preview.dev');
		await expect(t.mutation(internal.previewDev.ensurePreviewAdmin, {})).resolves.toEqual({
			created: false,
			updatedRole: true,
			updatedVerification: true,
			skipped: false
		});
		expect(await findUser(t, 'admin@preview.dev')).toMatchObject({
			_id,
			role: 'admin',
			emailVerified: true
		});
		expect(await preferences(t)).toEqual([
			expect.objectContaining({ email: 'admin@preview.dev', userId: _id })
		]);
	});

	it('creates the admin and its muted preference row on the first seed', async () => {
		const t = harness();
		await expect(t.mutation(internal.previewDev.ensurePreviewAdmin, {})).resolves.toMatchObject({
			created: true
		});
		const user = await findUser(t, 'admin@preview.dev');
		expect(user).toMatchObject({ role: 'admin', emailVerified: true });
		expect(await preferences(t)).toEqual([
			expect.objectContaining({
				email: 'admin@preview.dev',
				userId: (user as { _id: string })._id,
				isAdminUser: true,
				notifyNewSupportTickets: false,
				notifyUserReplies: false,
				notifyNewSignups: false,
				notifyNewCustomers: false,
				notifyCancellations: false
			})
		]);
	});

	it('changes no document when replayed with unchanged inputs', async () => {
		const t = harness();
		await t.mutation(internal.previewDev.ensurePreviewAdmin, {});
		const before = await seedDocuments(t);
		await expect(t.mutation(internal.previewDev.ensurePreviewAdmin, {})).resolves.toMatchObject({
			skipped: true
		});
		expect(await seedDocuments(t)).toEqual(before);
	});

	it.each(NotificationToggleFieldSchema.literals)(
		'restores only %s after it was turned on since the last seed',
		async (field) => {
			const t = harness();
			await t.mutation(internal.previewDev.ensurePreviewAdmin, {});
			await t.run(async (ctx) => {
				const row = await ctx.db.query('adminNotificationPreferences').first();
				await ctx.db.patch('adminNotificationPreferences', row!._id, { [field]: true });
			});
			const before = await seedDocuments(t);
			await t.mutation(internal.previewDev.ensurePreviewAdmin, {});
			const after = await seedDocuments(t);

			const [row] = before.preferences;
			expect(after).toEqual({
				...before,
				preferences: [{ ...row, [field]: false, updatedAt: expect.any(Number) }]
			});
			expect(after.preferences[0]!.updatedAt).toBeGreaterThan(row!.updatedAt);
		}
	);

	it('changes no document when replayed after another admin closed the preview admin', async () => {
		await expectClosedAdminReplaysUnchanged(
			harness(),
			internal.previewDev.ensurePreviewAdmin,
			'admin@preview.dev'
		);
	});

	it('refuses on a local dev backend and without a password', async () => {
		const t = harness();
		vi.stubEnv('LOCAL_CONVEX_DEV', 'true');
		await expect(t.mutation(internal.previewDev.ensurePreviewAdmin, {})).rejects.toThrow(
			'previewDev:ensurePreviewAdmin is for preview deployments only.'
		);
		vi.stubEnv('LOCAL_CONVEX_DEV', 'false');
		vi.stubEnv('PREVIEW_ADMIN_PASSWORD', '');
		await expect(t.mutation(internal.previewDev.ensurePreviewAdmin, {})).rejects.toThrow(
			'previewDev:ensurePreviewAdmin requires PREVIEW_ADMIN_PASSWORD env var to be set'
		);
		expect(await findUser(t, 'admin@preview.dev')).toBeNull();
	});
});
