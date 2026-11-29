// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest } from 'convex-test';
import { createFunctionHandle } from 'convex/server';
import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components, internal } from '../../convex/_generated/api';
import schema from '../../convex/schema';
import authSchema from '../../convex-components/betterAuth/schema';
import { getCounters } from '../admin/counters';
import { autumn } from '../autumn';
import { preloadComponent } from '../convexComponents.fixtures';
import { convexModules, preloadModules } from '../convexTest.modules';
import { SUPPORT_ERROR_CODES } from '../support/errors';
import { supportRateLimiter } from '../support/rateLimit';

const betterAuthModules = await preloadModules(
	import.meta.glob('../../convex-components/betterAuth/**/*.ts')
);
const rateLimiterComponent = await preloadComponent.rateLimiter();

const SITE_URL = 'https://visitor-isolation.test';
const DAY = 24 * 60 * 60 * 1000;

const harness = () => {
	const t = convexTest(schema, convexModules);
	t.registerComponent('betterAuth', authSchema, betterAuthModules);
	rateLimiterComponent.register(t);
	return t;
};
type Harness = ReturnType<typeof harness>;
type Caller = ReturnType<Harness['withIdentity']>;

type Kind = 'visitor' | 'account';

const userData = (kind: Kind, role = 'user') => {
	const now = Date.now();
	const id = crypto.randomUUID();
	return kind === 'visitor'
		? {
				name: 'Anonymous',
				email: `${id}@anonymous.placeholder.invalid`,
				emailVerified: false,
				isAnonymous: true,
				role,
				createdAt: now,
				updatedAt: now
			}
		: {
				name: 'Ada',
				email: `${id}@example.test`,
				emailVerified: false,
				isAnonymous: false,
				role,
				createdAt: now,
				updatedAt: now
			};
};

const documentId = (document: unknown) => (document as { _id: string })._id;

async function signIn(t: Harness, kind: Kind, role?: string) {
	const userId = documentId(
		await t.mutation(components.betterAuth.adapter.create, {
			input: { model: 'user', data: userData(kind, role) }
		})
	);
	const now = Date.now();
	const sessionId = documentId(
		await t.mutation(components.betterAuth.adapter.create, {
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
		})
	);
	return { userId, caller: t.withIdentity({ subject: userId, sessionId }) };
}

async function failure(call: Promise<unknown>) {
	const error = await call.then(
		() => undefined,
		(reason: unknown) => reason
	);
	if (!(error instanceof ConvexError)) throw new Error(`Expected a ConvexError, got ${error}`);
	return error.data;
}

const ACCOUNT_ONLY: Array<{ group: string; call: (caller: Caller) => Promise<unknown> }> = [
	{ group: 'aiChat/files', call: (c) => c.mutation(api.aiChat.files.generateUploadUrl, {}) },
	{
		group: 'aiChat/messages',
		call: (c) => c.query(api.aiChat.messages.getFileMetadataBatch, { urls: [] })
	},
	{ group: 'aiChat/threads', call: (c) => c.query(api.aiChat.threads.getWarmThread, {}) },
	{ group: 'messages', call: (c) => c.query(api.messages.list, {}) },
	{ group: 'oauth/connections', call: (c) => c.query(api.oauth.connections.endpoint, {}) },
	{ group: 'storage', call: (c) => c.mutation(api.storage.generateUploadUrl, {}) },
	{
		group: 'support/migration',
		call: (c) =>
			c.mutation(api.support.migration.migrateAnonymousTickets, {
				anonymousUserId: `anon_${crypto.randomUUID()}`
			})
	},
	{ group: 'users', call: (c) => c.query(api.users.viewer, {}) },
	{ group: 'admin/queries', call: (c) => c.query(api.admin.queries.getDashboardMetrics, {}) }
];

beforeEach(() => {
	vi.stubEnv('SITE_URL', SITE_URL);
	vi.stubEnv('BETTER_AUTH_SECRET', 'visitor-isolation-test-secret-value');
	vi.stubEnv('AUTUMN_SECRET_KEY', 'am_sk_test_visitor_isolation');
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe('a visitor session', () => {
	it.each(ACCOUNT_ONLY)('is refused by $group', async ({ call }) => {
		const { caller } = await signIn(harness(), 'visitor');
		await expect(failure(call(caller))).resolves.toBe('Unauthenticated');
	});

	it('is refused where an account session passes', async () => {
		const t = harness();
		const account = await signIn(t, 'account');
		await expect(account.caller.query(api.users.viewer, {})).resolves.toMatchObject({
			_id: account.userId
		});
	});

	it('is refused as the target of listAs, sendAs and viewerAs', async () => {
		const t = harness();
		const { userId } = await signIn(t, 'visitor');
		await expect(failure(t.query(internal.users.viewerAs, { userId }))).resolves.toBe(
			'Unauthenticated'
		);
		await expect(failure(t.query(internal.messages.listAs, { userId }))).resolves.toBe(
			'Unauthenticated'
		);
		await expect(
			failure(t.mutation(internal.messages.sendAs, { userId, body: 'hello' }))
		).resolves.toBe('Unauthenticated');
	});

	it('is no support account, so without a legacy id the widget refuses it', async () => {
		const { caller } = await signIn(harness(), 'visitor');
		await expect(failure(caller.mutation(api.support.threads.createThread, {}))).resolves.toEqual({
			code: SUPPORT_ERROR_CODES.authenticationRequired
		});
	});

	it('gets no OAuth grant', async () => {
		const t = harness();
		const onCreateHandle = await t.run(() => createFunctionHandle(internal.auth.onCreate));
		const { userId } = await signIn(t, 'visitor');
		await t.run((ctx) => ctx.db.insert('oauthGrantEpochs', { userId, epoch: 1 }));
		const now = Date.now();
		await expect(
			t.mutation(components.betterAuth.adapter.create, {
				input: {
					model: 'oauthConsent',
					data: {
						clientId: 'visitor-client',
						userId,
						referenceId: '1',
						scopes: ['mcp:read'],
						createdAt: now,
						updatedAt: now
					}
				},
				onCreateHandle
			})
		).rejects.toMatchObject({ data: { code: 'oauth_consent_user_missing' } });
	});

	it('gets no billing customer', async () => {
		const t = harness();
		const visitor = await signIn(t, 'visitor');
		const account = await signIn(t, 'account');
		const customerId = (caller: Caller) =>
			caller.run(async (ctx) => (await autumn.getAuthParams({ ctx })).identifierOpts.customerId);
		await expect(customerId(visitor.caller)).rejects.toThrow('No customer identifier found');
		await expect(customerId(account.caller)).resolves.toBe(account.userId);
	});
});

describe('the user lifecycle triggers', () => {
	async function lifecycle(t: Harness, kind: Kind) {
		const [onCreateHandle, onUpdateHandle, onDeleteHandle] = await t.run(() =>
			Promise.all([
				createFunctionHandle(internal.auth.onCreate),
				createFunctionHandle(internal.auth.onUpdate),
				createFunctionHandle(internal.auth.onDelete)
			])
		);
		const effects = () =>
			t.run(async (ctx) => ({
				totalUsers: (await getCounters(ctx)).totalUsers,
				welcomeRows: (await ctx.db.query('founderWelcomeEmails').take(10)).length,
				scheduled: (await ctx.db.system.query('_scheduled_functions').take(10)).length
			}));
		const userId = documentId(
			await t.mutation(components.betterAuth.adapter.create, {
				input: { model: 'user', data: userData(kind) },
				onCreateHandle
			})
		);
		const created = await effects();
		await t.mutation(components.betterAuth.adapter.updateOne, {
			input: {
				model: 'user',
				update: { emailVerified: true },
				where: [{ field: '_id', value: userId }]
			},
			onUpdateHandle
		});
		const verified = await effects();
		await t.mutation(components.betterAuth.adapter.deleteOne, {
			input: { model: 'user', where: [{ field: '_id', value: userId }] },
			onDeleteHandle
		});
		return { created, verified, deleted: await effects() };
	}

	async function withFounderContact() {
		const t = harness();
		const { userId } = await signIn(t, 'account', 'admin');
		await t.run((ctx) =>
			ctx.db.insert('adminSettings', {
				key: 'founderWelcome.contactUserId',
				value: userId,
				updatedAt: 1,
				updatedBy: userId
			})
		);
		return t;
	}

	it('count, mail and erase nothing for a visitor', async () => {
		const none = { totalUsers: 0, welcomeRows: 0, scheduled: 0 };
		await expect(lifecycle(await withFounderContact(), 'visitor')).resolves.toEqual({
			created: none,
			verified: none,
			deleted: none
		});
	});

	it('count and mail an account', async () => {
		const { created, verified, deleted } = await lifecycle(await withFounderContact(), 'account');
		expect(created).toMatchObject({ totalUsers: 1, welcomeRows: 1 });
		expect(verified.scheduled).toBeGreaterThan(created.scheduled);
		expect(deleted.totalUsers).toBe(0);
	});
});

describe('the admin user views', () => {
	it('leave visitors out of lists, counts and metrics', async () => {
		const t = harness();
		const admin = await signIn(t, 'account', 'admin');
		const account = await signIn(t, 'account');
		await signIn(t, 'visitor');

		const listed = await admin.caller.query(api.admin.queries.listUsers, { numItems: 10 });
		expect(listed.items.map((user) => user.id).sort()).toEqual(
			[admin.userId, account.userId].sort()
		);
		await expect(admin.caller.query(api.admin.queries.getUserCount, { search: 'a' })).resolves.toBe(
			2
		);
		await expect(
			admin.caller.query(api.admin.queries.getDashboardMetrics, {})
		).resolves.toMatchObject({ activeIn24h: 2, recentSignups: 2 });
	});

	it('refuse a visitor as the target of a role change', async () => {
		const t = harness();
		const admin = await signIn(t, 'account', 'admin');
		const { userId } = await signIn(t, 'visitor');

		await expect(
			failure(admin.caller.mutation(api.admin.mutations.setUserRole, { userId, role: 'admin' }))
		).resolves.toMatchObject({ code: 'ADMIN_USER_NOT_FOUND' });
	});

	it('list accounts created before the field existed', async () => {
		const t = harness();
		const admin = await signIn(t, 'account', 'admin');
		const { isAnonymous: _, ...legacy } = userData('account');
		const legacyId = documentId(
			await t.mutation(components.betterAuth.adapter.create, {
				input: { model: 'user', data: legacy }
			})
		);

		const listed = await admin.caller.query(api.admin.queries.listUsers, { numItems: 10 });
		expect(listed.items.map((user) => user.id).sort()).toEqual([admin.userId, legacyId].sort());
	});

	it('fill a page behind any number of newer visitors', async () => {
		const t = harness();
		const admin = await signIn(t, 'account', 'admin');
		const account = await signIn(t, 'account');
		for (let created = 0; created < 205; created++) {
			await t.mutation(components.betterAuth.adapter.create, {
				input: { model: 'user', data: userData('visitor') }
			});
		}

		const listed = await admin.caller.query(api.admin.queries.listUsers, { numItems: 10 });
		expect(listed.items.map((user) => user.id).sort()).toEqual(
			[admin.userId, account.userId].sort()
		);
		expect(listed.isDone).toBe(true);
	});
});

describe('visitor session issuance', () => {
	const signInAnonymously = (t: Harness) =>
		t.fetch('/api/auth/sign-in/anonymous', {
			method: 'POST',
			headers: { origin: SITE_URL, 'content-type': 'application/json' },
			body: '{}'
		});

	it('stops at the shared bucket', async () => {
		const t = harness();
		expect((await signInAnonymously(t)).status).toBe(200);
		await t.run(async (ctx) => {
			while ((await supportRateLimiter.limit(ctx, 'visitorSessionIssue')).ok);
		});
		expect((await signInAnonymously(t)).status).toBe(429);
	});
});
