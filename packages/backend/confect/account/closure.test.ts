// @vitest-environment node
import type {
	DataModelFromSchemaDefinition,
	GenericMutationCtx,
	GenericSchema,
	SchemaDefinition
} from 'convex/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components, internal } from '../../convex/_generated/api';
import schema from '../../convex/schema';
import authSchema from '../../convex-components/betterAuth/schema';
import { raiseEpoch } from '../oauth/grants';
import { deleteTestUser } from '../tests';
import { REOPEN_COOLDOWN_MS, continueCleanup, otherOpenAdminExists } from './closure';
import type { AccountClosureHook } from './closureHooks';
import {
	HOUR,
	PASSWORD,
	closeAccount,
	createUser,
	harness,
	rawInsert,
	rawRows,
	stubAuthEnv,
	type Harness
} from './lifecycle.fixtures';

const DAY = 24 * HOUR;
const ROWS = 5000;
const network = vi.fn<typeof fetch>();
const hooks = vi.hoisted((): AccountClosureHook[] => []);

vi.mock('./closureHooks', () => ({ accountClosureHooks: hooks }));

beforeEach(() => {
	stubAuthEnv();
	vi.stubEnv('CAPABILITY_PROFILE', 'local');
	vi.stubEnv('AUTUMN_SECRET_KEY', undefined);
	network.mockReset();
	network.mockRejectedValue(new Error('unexpected network call'));
	vi.stubGlobal('fetch', network);
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
	hooks.length = 0;
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

type AuthCtx = GenericMutationCtx<DataModelFromSchemaDefinition<typeof authSchema>>;

/** convex-test exposes component database access at runtime, without a public type. */
const inAuth = <T>(t: Harness, run: (ctx: AuthCtx) => Promise<T>): Promise<T> =>
	(
		t as Harness & {
			runInComponent: <S extends SchemaDefinition<GenericSchema, boolean>>(
				component: string,
				handler: (ctx: GenericMutationCtx<DataModelFromSchemaDefinition<S>>) => Promise<T>
			) => Promise<T>;
		}
	).runInComponent('betterAuth', run);

const drain = (t: Harness) => t.finishAllScheduledFunctions(vi.runAllTimers);

const scheduled = (t: Harness) =>
	t.run(async (ctx) =>
		(await ctx.db.system.query('_scheduled_functions').collect())
			.filter((job) => job.state.kind === 'pending')
			.map((job) => job.name)
	);

async function signedIn(
	t: Harness,
	userId: string,
	session: { age?: number; impersonatedBy?: string } = {}
) {
	const now = Date.now();
	const createdAt = now - (session.age ?? 0);
	const sessionId = await rawInsert(t, 'session', {
		userId,
		token: crypto.randomUUID(),
		expiresAt: now + DAY,
		createdAt,
		updatedAt: createdAt,
		...(session.impersonatedBy ? { impersonatedBy: session.impersonatedBy } : {})
	});
	return t.withIdentity({ subject: userId, sessionId });
}

type Caller = Awaited<ReturnType<typeof signedIn>>;

const close = (caller: Caller) => caller.action(internal.account.closure.close, {});

const closedAt = async (t: Harness, userId: string) =>
	((await rawRows(t, 'user', '_id', userId))[0]?.closedAt as number | null | undefined) ?? null;

const epoch = (t: Harness, userId: string) =>
	t.run(
		async (ctx) =>
			(
				await ctx.db
					.query('oauthGrantEpochs')
					.withIndex('by_userId', (q) => q.eq('userId', userId))
					.unique()
			)?.epoch ?? 0
	);

/** Every set cleanup empties, counted in the component. */
const authority = (t: Harness, userId: string) =>
	inAuth(t, async (ctx) => ({
		sessions: (
			await ctx.db
				.query('session')
				.withIndex('userId', (q) => q.eq('userId', userId))
				.take(ROWS)
		).length,
		impersonations: (
			await ctx.db
				.query('session')
				.withIndex('impersonatedBy', (q) => q.eq('impersonatedBy', userId))
				.take(ROWS)
		).length,
		consents: (
			await ctx.db
				.query('oauthConsent')
				.withIndex('userId', (q) => q.eq('userId', userId))
				.take(ROWS)
		).length,
		accessTokens: (
			await ctx.db
				.query('oauthAccessToken')
				.withIndex('userId', (q) => q.eq('userId', userId))
				.take(ROWS)
		).length,
		refreshTokens: (
			await ctx.db
				.query('oauthRefreshToken')
				.withIndex('userId', (q) => q.eq('userId', userId))
				.take(ROWS)
		).length,
		resets: (
			await ctx.db
				.query('verification')
				.withIndex('value', (q) => q.eq('value', userId))
				.take(ROWS)
		).filter((row) => row.identifier.startsWith('reset-password:')).length
	}));

const NONE = {
	sessions: 0,
	impersonations: 0,
	consents: 0,
	accessTokens: 0,
	refreshTokens: 0,
	resets: 0
};

/** Rows in every set, including an offline refresh token and an access token without a session. */
async function seedAuthority(t: Harness, userId: string, sessions = 1) {
	const now = Date.now();
	await inAuth(t, async (ctx) => {
		for (let i = 0; i < sessions; i++) {
			await ctx.db.insert('session', {
				userId,
				token: crypto.randomUUID(),
				expiresAt: now + DAY,
				createdAt: now,
				updatedAt: now
			});
		}
		await ctx.db.insert('oauthConsent', {
			clientId: 'client',
			userId,
			referenceId: 'reference-0',
			scopes: ['mcp:read', 'offline_access'],
			createdAt: now,
			updatedAt: now
		});
		await ctx.db.insert('oauthAccessToken', {
			token: crypto.randomUUID(),
			clientId: 'client',
			userId,
			referenceId: 'reference-0',
			scopes: ['mcp:read'],
			expiresAt: now + HOUR,
			createdAt: now
		});
		await ctx.db.insert('oauthRefreshToken', {
			token: crypto.randomUUID(),
			clientId: 'client',
			userId,
			referenceId: 'reference-0',
			scopes: ['mcp:read', 'offline_access'],
			expiresAt: now + DAY,
			createdAt: now
		});
		await ctx.db.insert('verification', {
			identifier: `reset-password:${crypto.randomUUID()}`,
			value: userId,
			expiresAt: now + HOUR,
			createdAt: now,
			updatedAt: now
		});
	});
}

/** Every application table except the grant epoch, which closure raises. */
const appRows = (t: Harness) =>
	t.run(async (ctx) => {
		const names = Object.keys(schema.tables).filter((name) => name !== 'oauthGrantEpochs') as Array<
			keyof typeof schema.tables
		>;
		return Object.fromEntries(
			await Promise.all(names.map(async (name) => [name, await ctx.db.query(name).take(ROWS)]))
		);
	});

/** Every Better Auth component table. */
const authRows = (t: Harness) =>
	inAuth(t, async (ctx) => {
		const names = Object.keys(authSchema.tables) as Array<keyof typeof authSchema.tables>;
		return Object.fromEntries(
			await Promise.all(names.map(async (name) => [name, await ctx.db.query(name).take(ROWS)]))
		) as Record<string, Array<Record<string, unknown>>>;
	});

/** The component rows a closure of `userId` leaves: its authority rows go and its user row gets `closedAt`. */
const afterClosure = (rows: Record<string, Array<Record<string, unknown>>>, userId: string) => {
	const authority = (model: string, row: Record<string, unknown>) =>
		(model === 'session' && (row.userId === userId || row.impersonatedBy === userId)) ||
		(['oauthConsent', 'oauthAccessToken', 'oauthRefreshToken'].includes(model) &&
			row.userId === userId) ||
		(model === 'verification' &&
			row.value === userId &&
			String(row.identifier).startsWith('reset-password:'));
	return Object.fromEntries(
		Object.entries(rows).map(([model, list]) => [
			model,
			list
				.filter((row) => !authority(model, row))
				.map((row) =>
					model === 'user' && row._id === userId
						? { ...row, closedAt: expect.any(Number), updatedAt: expect.any(Number) }
						: row
				)
		])
	);
};

/** Rows a closure must keep for a user: support, files, AI usage, OAuth uses, notes, mail state, a passkey and a non-reset verification. */
async function seedKept(t: Harness, userId: string) {
	const now = Date.now();
	await rawInsert(t, 'passkey', {
		userId,
		publicKey: 'key',
		credentialID: crypto.randomUUID(),
		counter: 3,
		deviceType: 'singleDevice',
		backedUp: false,
		createdAt: now
	});
	await rawInsert(t, 'verification', {
		identifier: `email-verification:${userId}`,
		value: userId,
		expiresAt: now + HOUR,
		createdAt: now,
		updatedAt: now
	});
	return t.run(async (ctx) => {
		const { _id: threadId } = await ctx.runMutation(components.agent.threads.createThread, {
			userId
		});
		await ctx.runMutation(components.agent.messages.addMessages, {
			threadId,
			userId,
			messages: [{ message: { role: 'user', content: 'Hello' } }]
		});
		await ctx.db.insert('supportThreads', {
			threadId,
			userId,
			status: 'open',
			createdAt: now,
			updatedAt: now
		});
		await ctx.db.insert('aiChatThreads', { threadId, userId, createdAt: now });
		await ctx.db.insert('messages', { userId, body: 'Hello' });
		await ctx.db.insert('fileOwners', { fileId: `file-${userId}`, ownerId: userId });
		await ctx.db.insert('fileMetadata', {
			fileId: `file-${userId}`,
			storageId: `storage-${userId}`,
			createdAt: now
		});
		const tokens = { inputTokens: 1, outputTokens: 1, totalTokens: 2, costUsd: 0 };
		await ctx.db.insert('aiUsage', {
			userId,
			feature: 'ai_chat',
			status: 'ok',
			models: [{ model: 'model', ...tokens, costSource: 'native' }],
			...tokens,
			costSource: 'native',
			at: now
		});
		await ctx.db.insert('oauthConnectionUses', {
			userId,
			clientId: 'client',
			grant: 'grant',
			lastUsedAt: now
		});
		await ctx.db.insert('internalUserNotes', {
			userId,
			adminUserId: 'admin',
			content: 'note',
			createdAt: now
		});
		await ctx.db.insert('personalEmailSuppressions', { userId, createdAt: now });
		await ctx.db.insert('founderWelcomeEmails', {
			userId,
			signupEmail: `${userId}@closure.test`,
			status: 'sent',
			createdAt: now
		});
		return threadId;
	});
}

const agentMessages = (t: Harness, threadIds: string[]) =>
	t.run(async (ctx) =>
		Promise.all(
			threadIds.map(
				async (threadId) =>
					(
						await ctx.runQuery(components.agent.messages.listMessagesByThreadId, {
							threadId,
							order: 'asc',
							paginationOpts: { cursor: null, numItems: 100 }
						})
					).page
			)
		)
	);

const reopen = async (t: Harness, adminId: string, userId: string) =>
	(await signedIn(t, adminId)).mutation(api.admin.mutations.reopenAccount, { userId });

describe('closing an account', () => {
	it('closes, raises the epoch, empties every authority set and keeps every other row', async () => {
		const t = harness();
		const user = await createUser(t, { password: PASSWORD });
		const other = await createUser(t, { password: PASSWORD });
		const threads = [await seedKept(t, user.id), await seedKept(t, other.id)];
		await seedAuthority(t, user.id, 3);
		await seedAuthority(t, other.id);
		await rawInsert(t, 'oauthAccessToken', {
			token: crypto.randomUUID(),
			clientId: 'machine',
			scopes: ['mcp:read'],
			expiresAt: Date.now() + HOUR,
			createdAt: Date.now()
		});
		await t.run((ctx) => raiseEpoch(ctx.db, other.id));
		const caller = await signedIn(t, user.id);
		const apps = await appRows(t);
		const auth = await authRows(t);
		const messages = await agentMessages(t, threads);

		await expect(close(caller)).resolves.toEqual({ ok: true });
		await drain(t);

		expect(await closedAt(t, user.id)).toEqual(expect.any(Number));
		expect(await epoch(t, user.id)).toBe(1);
		expect(await epoch(t, other.id)).toBe(1);
		expect(await authority(t, user.id)).toEqual(NONE);
		expect(await appRows(t)).toEqual(apps);
		expect(await authRows(t)).toEqual(afterClosure(auth, user.id));
		expect(await agentMessages(t, threads)).toEqual(messages);
		expect(network).not.toHaveBeenCalled();
	});

	it('creates no signing key when it closes or refuses', async () => {
		const t = harness();
		const signingKeys = () => inAuth(t, (ctx) => ctx.db.query('jwks').take(ROWS));
		const user = await createUser(t);
		vi.stubEnv('AUTUMN_SECRET_KEY', 'am_sk_local_e2e_dummy');
		await expect(close(await signedIn(t, user.id))).resolves.toEqual({
			ok: false,
			code: 'BILLING_UNAVAILABLE'
		});
		expect(await signingKeys()).toEqual([]);

		vi.stubEnv('AUTUMN_SECRET_KEY', undefined);
		await expect(close(await signedIn(t, user.id))).resolves.toEqual({ ok: true });
		expect(await signingKeys()).toEqual([]);
	});

	it('refuses a second close of a closed account as unauthenticated and writes nothing', async () => {
		const t = harness();
		const user = await createUser(t);
		const caller = await signedIn(t, user.id);
		await close(caller);
		const first = await closedAt(t, user.id);

		await expect(close(caller)).rejects.toThrow();

		expect(await closedAt(t, user.id)).toBe(first);
		expect(await epoch(t, user.id)).toBe(1);
	});
});

describe('closing refusals', () => {
	it('refuses a stale session and an impersonation session', async () => {
		const t = harness();
		const user = await createUser(t);
		const admin = await createUser(t, { role: 'admin' });
		await expect(close(await signedIn(t, user.id, { age: 2 * DAY }))).resolves.toEqual({
			ok: false,
			code: 'SESSION_NOT_FRESH'
		});
		await expect(close(await signedIn(t, user.id, { impersonatedBy: admin.id }))).resolves.toEqual({
			ok: false,
			code: 'IMPERSONATION_NOT_ALLOWED'
		});
		expect(await closedAt(t, user.id)).toBeNull();
	});

	it('limits attempts per user', async () => {
		const t = harness();
		vi.stubEnv('AUTUMN_SECRET_KEY', 'am_sk_local_e2e_dummy');
		const user = await createUser(t);
		const caller = await signedIn(t, user.id);
		for (let i = 0; i < 5; i++) {
			await expect(close(caller)).resolves.toEqual({ ok: false, code: 'BILLING_UNAVAILABLE' });
		}
		await expect(close(caller)).resolves.toEqual({ ok: false, code: 'RATE_LIMITED' });
		expect(await closedAt(t, user.id)).toBeNull();
	});

	it('charges one attempt per close, also when the close commits', async () => {
		const t = harness();
		vi.stubEnv('AUTUMN_SECRET_KEY', 'am_sk_local_e2e_dummy');
		const user = await createUser(t);
		const caller = await signedIn(t, user.id);
		for (let i = 0; i < 4; i++) {
			await expect(close(caller)).resolves.toEqual({ ok: false, code: 'BILLING_UNAVAILABLE' });
		}
		vi.stubEnv('AUTUMN_SECRET_KEY', undefined);
		await expect(close(caller)).resolves.toEqual({ ok: true });
	});

	it('checks the admission again at commit, after the billing read', async () => {
		const t = harness();
		vi.stubEnv('AUTUMN_SECRET_KEY', 'am_sk_test_closure');
		const admin = await createUser(t, { role: 'admin' });
		const other = await createUser(t, { role: 'admin' });
		let reading!: () => void;
		let release!: () => void;
		const started = new Promise<void>((resolve) => (reading = resolve));
		const answered = new Promise<void>((resolve) => (release = resolve));
		network.mockImplementation(async () => {
			reading();
			await answered;
			return new Response('{}', { status: 404 });
		});

		const pending = close(await signedIn(t, admin.id));
		await started;
		await closeAccount(t, other.id);
		release();

		await expect(pending).resolves.toEqual({ ok: false, code: 'LAST_ADMIN' });
		expect(await closedAt(t, admin.id)).toBeNull();
		expect(await epoch(t, admin.id)).toBe(0);
		expect(await scheduled(t)).toEqual([]);
	});

	it('refuses the last open admin and lets an admin close while another admin is open', async () => {
		const t = harness();
		const admin = await createUser(t, { role: 'admin' });
		const closedAdmin = await createUser(t, { role: 'admin' });
		await closeAccount(t, closedAdmin.id);
		const caller = await signedIn(t, admin.id);
		await expect(close(caller)).resolves.toEqual({ ok: false, code: 'LAST_ADMIN' });

		await createUser(t, { role: 'admin' });
		await expect(close(caller)).resolves.toEqual({ ok: true });
	});

	it('finds an open admin who sorts after 100 closed admins', async () => {
		const t = harness();
		const admin = await createUser(t, { role: 'admin' });
		for (let i = 0; i < 100; i++) {
			const closed = await createUser(t, { role: 'admin' });
			await closeAccount(t, closed.id);
		}
		const late = await createUser(t, { role: 'admin' });
		expect(await t.run((ctx) => otherOpenAdminExists(ctx, admin.id))).toBe(true);
		await closeAccount(t, late.id);
		expect(await t.run((ctx) => otherOpenAdminExists(ctx, admin.id))).toBe(false);
	});

	it('lets an admin demote a closed admin behind 1,000 closed admins', async () => {
		const t = harness();
		const target = await createUser(t, { role: 'admin' });
		await closeAccount(t, target.id);
		await inAuth(t, async (ctx) => {
			const now = Date.now();
			for (let i = 0; i < 1000; i++) {
				await ctx.db.insert('user', {
					name: 'Ada',
					email: `closed-admin-${i}@closure.test`,
					emailVerified: true,
					role: 'admin',
					createdAt: now,
					updatedAt: now,
					closedAt: now
				});
			}
		});
		const actor = await createUser(t, { role: 'admin' });
		await expect(
			(await signedIn(t, actor.id)).mutation(api.admin.mutations.setUserRole, {
				userId: target.id,
				role: 'user'
			})
		).resolves.toEqual({ success: true });
	});

	it('lets an admin demote a closed admin and an open one while the actor stays open', async () => {
		const t = harness();
		const actor = await createUser(t, { role: 'admin' });
		const closed = await createUser(t, { role: 'admin' });
		const open = await createUser(t, { role: 'admin' });
		await closeAccount(t, closed.id);
		const caller = await signedIn(t, actor.id);
		for (const target of [closed, open]) {
			await expect(
				caller.mutation(api.admin.mutations.setUserRole, { userId: target.id, role: 'user' })
			).resolves.toEqual({ success: true });
		}
	});
});

describe('billing preflight of a closure', () => {
	const productRead = (body: unknown, status = 200) =>
		network.mockResolvedValue(new Response(JSON.stringify(body), { status }));

	it.each([
		['a blank key', ''],
		['a sentinel key', 'am_sk_local_e2e_dummy']
	])('answers BILLING_UNAVAILABLE for %s without a request', async (_name, key) => {
		const t = harness();
		vi.stubEnv('AUTUMN_SECRET_KEY', key);
		const user = await createUser(t);
		await expect(close(await signedIn(t, user.id))).resolves.toEqual({
			ok: false,
			code: 'BILLING_UNAVAILABLE'
		});
		expect(network).not.toHaveBeenCalled();
	});

	it('answers BILLING_UNAVAILABLE for a missing key where billing is required', async () => {
		const t = harness();
		vi.stubEnv('CAPABILITY_PROFILE', 'production');
		const user = await createUser(t);
		await expect(close(await signedIn(t, user.id))).resolves.toEqual({
			ok: false,
			code: 'BILLING_UNAVAILABLE'
		});
		expect(network).not.toHaveBeenCalled();
	});

	it('refuses a running subscription after one read and writes no closure effect', async () => {
		const t = harness();
		vi.stubEnv('AUTUMN_SECRET_KEY', 'am_sk_test_closure');
		productRead({ products: [{ id: 'pro', status: 'active' }] });
		const user = await createUser(t);
		await seedAuthority(t, user.id);
		const caller = await signedIn(t, user.id);
		const before = await authority(t, user.id);

		await expect(close(caller)).resolves.toEqual({ ok: false, code: 'ACTIVE_SUBSCRIPTION' });

		expect(network).toHaveBeenCalledTimes(1);
		expect(String(network.mock.calls[0]?.[0])).toContain(`/customers/${user.id}`);
		expect(network.mock.calls[0]?.[1]?.method ?? 'GET').toBe('GET');
		expect(await closedAt(t, user.id)).toBeNull();
		expect(await epoch(t, user.id)).toBe(0);
		expect(await scheduled(t)).toEqual([]);
		expect(await authority(t, user.id)).toEqual(before);
	});

	it.each([
		['no customer', 404, {}],
		['a cancelled plan', 200, { products: [{ id: 'pro', status: 'active', canceled_at: 1 }] }]
	])('closes with %s', async (_name, status, body) => {
		const t = harness();
		vi.stubEnv('AUTUMN_SECRET_KEY', 'am_sk_test_closure');
		productRead(body, status);
		const user = await createUser(t);
		await expect(close(await signedIn(t, user.id))).resolves.toEqual({ ok: true });
	});
});

describe('closure hooks', () => {
	const marker = (t: Harness, userId: string) =>
		t.run((ctx) =>
			ctx.db
				.query('passkeyNudgeDismissals')
				.withIndex('by_userId', (q) => q.eq('userId', userId))
				.take(ROWS)
		);

	it('commits a hook’s effects once per closure and runs it again after a reopen', async () => {
		const t = harness();
		const user = await createUser(t);
		const admin = await createUser(t, { role: 'admin' });
		const calls: number[] = [];
		hooks.push(async (ctx, account) => {
			calls.push(account.closedAt);
			await ctx.db.insert('passkeyNudgeDismissals', {
				userId: account.userId,
				deferredUntil: account.closedAt
			});
		});
		await expect(close(await signedIn(t, user.id))).resolves.toEqual({ ok: true });
		expect(await marker(t, user.id)).toHaveLength(1);

		await drain(t);
		await closeAccount(t, user.id, Date.now() - REOPEN_COOLDOWN_MS);
		await expect(reopen(t, admin.id, user.id)).resolves.toEqual({ success: true });
		expect(await closedAt(t, user.id)).toBeNull();
		await expect(close(await signedIn(t, user.id))).resolves.toEqual({ ok: true });

		expect(calls).toHaveLength(2);
		expect(await marker(t, user.id)).toHaveLength(2);
	});

	it('rolls back the closure, every hook write and the scheduled job when a later hook throws', async () => {
		const t = harness();
		const user = await createUser(t);
		hooks.push(
			async (ctx, account) => {
				await ctx.db.insert('passkeyNudgeDismissals', {
					userId: account.userId,
					deferredUntil: account.closedAt
				});
				await ctx.runMutation(components.betterAuth.adapter.updateOne, {
					input: {
						model: 'user',
						where: [{ field: '_id', operator: 'eq', value: account.userId }],
						update: { name: 'Hooked' }
					}
				});
				await ctx.scheduler.runAfter(0, internal.account.closure.continueCleanup, {
					userId: account.userId
				});
			},
			async () => {
				throw new Error('fork hook failed');
			}
		);

		await expect(close(await signedIn(t, user.id))).rejects.toThrow('fork hook failed');

		expect(await closedAt(t, user.id)).toBeNull();
		expect(await epoch(t, user.id)).toBe(0);
		expect(await marker(t, user.id)).toEqual([]);
		expect((await rawRows(t, 'user', '_id', user.id))[0]?.name).toBe('Ada');
		expect(await scheduled(t)).toEqual([]);
	});
});

describe('cleanup after a closure', () => {
	const pass = (t: Harness, userId: string) =>
		t.mutation(internal.account.closure.continueCleanup, { userId });

	const pageCases = (page: number) =>
		[
			[0, 0, []],
			[page, 0, []],
			[page + 1, 1, ['account/closure:continueCleanup']]
		] as const;

	it.each(pageCases(50))('deletes one page of %i sessions per pass', async (count, left, next) => {
		const t = harness();
		const user = await createUser(t);
		await closeAccount(t, user.id);
		await inAuth(t, async (ctx) => {
			for (let i = 0; i < count; i++) {
				await ctx.db.insert('session', {
					userId: user.id,
					token: `token-${i}`,
					expiresAt: Date.now() + DAY,
					createdAt: Date.now(),
					updatedAt: Date.now()
				});
			}
		});

		await pass(t, user.id);

		expect((await authority(t, user.id)).sessions).toBe(left);
		expect(await scheduled(t)).toEqual(next);
	});

	it.each(pageCases(500))(
		'deletes one page of %i access tokens per pass',
		async (count, left, next) => {
			const t = harness();
			const user = await createUser(t);
			await closeAccount(t, user.id);
			await inAuth(t, async (ctx) => {
				for (let i = 0; i < count; i++) {
					await ctx.db.insert('oauthAccessToken', {
						token: `token-${i}`,
						clientId: 'client',
						userId: user.id,
						referenceId: 'reference-0',
						scopes: ['mcp:read'],
						expiresAt: Date.now() + HOUR,
						createdAt: Date.now()
					});
				}
			});

			await pass(t, user.id);

			expect((await authority(t, user.id)).accessTokens).toBe(left);
			expect(await scheduled(t)).toEqual(next);
		}
	);

	it.each([
		['oauthConsent', 'userId'],
		['oauthAccessToken', 'userId'],
		['oauthRefreshToken', 'userId'],
		['verification', 'value']
	] as const)('deletes %s rows without a delete trigger', async (model, field) => {
		const t = harness();
		const user = await createUser(t);
		await seedAuthority(t, user.id);
		const [doc] = await rawRows(t, model, field, user.id);
		await closeAccount(t, user.id);
		const state = async () => ({
			app: await appRows(t),
			epochs: await t.run((ctx) => ctx.db.query('oauthGrantEpochs').take(ROWS)),
			auth: await authRows(t),
			scheduled: await scheduled(t)
		});
		const before = await state();

		await t.mutation(internal.auth.onDelete, { model, doc });

		expect(
			await state(),
			`${model} has an onDelete trigger now: account/closure.ts must pass onDeleteHandle for its cleanup set`
		).toEqual(before);
	});

	it('deletes an admin’s impersonation session of the closing user and audits it once', async () => {
		const t = harness();
		const user = await createUser(t);
		const admin = await createUser(t, { role: 'admin' });
		await signedIn(t, user.id, { impersonatedBy: admin.id });
		await closeAccount(t, user.id);

		await pass(t, user.id);
		await drain(t);

		expect(await authority(t, user.id)).toEqual(NONE);
		const audits = await t.run((ctx) => ctx.db.query('adminAuditLogs').take(ROWS));
		expect(
			audits.map(({ action, adminUserId, targetUserId }) => [action, adminUserId, targetUserId])
		).toEqual([['stop_impersonation', admin.id, user.id]]);
	});

	it('lets a stale pass delete only the closed user’s rows after a reopen and a second closure', async () => {
		const t = harness();
		const user = await createUser(t);
		const other = await createUser(t);
		const admin = await createUser(t, { role: 'admin' });
		await closeAccount(t, user.id, Date.now() - REOPEN_COOLDOWN_MS);
		await expect(reopen(t, admin.id, user.id)).resolves.toEqual({ success: true });
		await seedAuthority(t, user.id);
		await seedAuthority(t, other.id);
		const otherRows = await authority(t, other.id);
		await closeAccount(t, user.id);

		await pass(t, user.id);
		await drain(t);

		expect(await authority(t, user.id)).toEqual(NONE);
		expect(await authority(t, other.id)).toEqual(otherRows);
	});

	it('empties 1,501 sessions and every other set through one chain', async () => {
		const t = harness();
		const user = await createUser(t);
		await seedAuthority(t, user.id, 1501);
		await closeAccount(t, user.id);

		await pass(t, user.id);
		await drain(t);

		expect(await authority(t, user.id)).toEqual(NONE);
	});

	it('deletes the impersonation sessions a closed admin holds and audits each', async () => {
		const t = harness();
		const admin = await createUser(t, { role: 'admin' });
		const targets = [await createUser(t), await createUser(t)];
		for (const target of targets) await signedIn(t, target.id, { impersonatedBy: admin.id });
		await closeAccount(t, admin.id);

		await pass(t, admin.id);
		await drain(t);

		expect(await authority(t, admin.id)).toEqual(NONE);
		const audits = await t.run((ctx) => ctx.db.query('adminAuditLogs').take(ROWS));
		expect(
			audits.map(({ action, adminUserId, targetUserId }) => [action, adminUserId, targetUserId])
		).toEqual(
			expect.arrayContaining(targets.map((target) => ['stop_impersonation', admin.id, target.id]))
		);
		expect(audits).toHaveLength(2);
	});

	it('writes nothing for an open or deleted user', async () => {
		const t = harness();
		const user = await createUser(t);
		await seedAuthority(t, user.id);
		const before = await authority(t, user.id);

		await pass(t, user.id);
		await pass(t, 'missing-user');

		expect(await authority(t, user.id)).toEqual(before);
		expect(await scheduled(t)).toEqual([]);
	});

	it('logs a pass that deletes nothing while rows remain and schedules nothing', async () => {
		const t = harness();
		const user = await createUser(t);
		await seedAuthority(t, user.id);
		await closeAccount(t, user.id);

		await t.run((ctx) =>
			continueCleanup(
				{
					...ctx,
					runMutation: (async () => ({
						ids: [],
						isDone: true
					})) as unknown as typeof ctx.runMutation
				},
				user.id
			)
		);

		expect(console.error).toHaveBeenCalledWith({ code: 'account_closure_cleanup_stalled' });
		expect(await scheduled(t)).toEqual([]);
		expect((await authority(t, user.id)).sessions).toBe(1);
	});

	it('keeps the account closed when a pass throws, and a reopen attempt restarts the sweep', async () => {
		const t = harness();
		const user = await createUser(t);
		const admin = await createUser(t, { role: 'admin' });
		await seedAuthority(t, user.id);
		await closeAccount(t, user.id, Date.now() - REOPEN_COOLDOWN_MS);

		await expect(
			t.run((ctx) =>
				continueCleanup(
					{
						...ctx,
						runMutation: (async () => {
							throw new Error('pass failed');
						}) as unknown as typeof ctx.runMutation
					},
					user.id
				)
			)
		).rejects.toThrow('pass failed');
		expect(await closedAt(t, user.id)).toEqual(expect.any(Number));

		const caller = await signedIn(t, admin.id);
		await expect(
			caller.mutation(api.admin.mutations.reopenAccount, { userId: user.id })
		).resolves.toEqual({ success: false, code: 'CLEANUP_PENDING' });
		expect(await scheduled(t)).toEqual(['account/closure:continueCleanup']);
		await drain(t);
		expect(await authority(t, user.id)).toEqual(NONE);
		await expect(
			caller.mutation(api.admin.mutations.reopenAccount, { userId: user.id })
		).resolves.toEqual({ success: true });
	});
});

describe('reopening an account', () => {
	it('lets only an admin reopen and refuses an open account', async () => {
		const t = harness();
		const user = await createUser(t);
		const stranger = await createUser(t);
		const admin = await createUser(t, { role: 'admin' });
		await closeAccount(t, user.id, Date.now() - REOPEN_COOLDOWN_MS);
		await expect(reopen(t, stranger.id, user.id)).rejects.toThrow();
		expect(await closedAt(t, user.id)).toEqual(expect.any(Number));

		await expect(reopen(t, admin.id, admin.id)).rejects.toThrow('ADMIN_ACCOUNT_NOT_CLOSED');
	});

	it('waits for the cooldown, reopens, audits and keeps the ban state', async () => {
		const t = harness();
		const user = await createUser(t);
		const admin = await createUser(t, { role: 'admin' });
		await t.mutation(components.betterAuth.adapter.updateOne, {
			input: {
				model: 'user',
				where: [{ field: '_id', operator: 'eq', value: user.id }],
				update: { banned: true, banReason: 'spam' }
			}
		});
		await closeAccount(t, user.id);
		await expect(reopen(t, admin.id, user.id)).resolves.toEqual({
			success: false,
			code: 'REOPEN_TOO_EARLY'
		});

		const closed = Date.now() - REOPEN_COOLDOWN_MS;
		await closeAccount(t, user.id, closed);
		await expect(reopen(t, admin.id, user.id)).resolves.toEqual({ success: true });

		expect((await rawRows(t, 'user', '_id', user.id))[0]).toMatchObject({
			closedAt: null,
			banned: true,
			banReason: 'spam'
		});
		const audits = await t.run((ctx) =>
			ctx.db
				.query('adminAuditLogs')
				.withIndex('by_target_action', (q) =>
					q.eq('targetUserId', user.id).eq('action', 'reopen_account')
				)
				.take(ROWS)
		);
		expect(audits).toEqual([
			expect.objectContaining({ adminUserId: admin.id, metadata: { closedAt: closed } })
		]);
	});

	it('refuses a reopen 64 minutes after the closure and allows it at 65', async () => {
		const t = harness();
		const user = await createUser(t);
		const admin = await createUser(t, { role: 'admin' });
		const MINUTE = 60_000;
		await closeAccount(t, user.id, Date.now() - 64 * MINUTE);
		await expect(reopen(t, admin.id, user.id)).resolves.toEqual({
			success: false,
			code: 'REOPEN_TOO_EARLY'
		});
		await closeAccount(t, user.id, Date.now() - 65 * MINUTE);
		await expect(reopen(t, admin.id, user.id)).resolves.toEqual({ success: true });
	});

	it('deactivates a closed admin’s preferences at close and re-syncs them at reopen', async () => {
		const t = harness();
		const admin = await createUser(t, { role: 'admin' });
		const other = await createUser(t, { role: 'admin' });
		const preference = () =>
			t.run((ctx) =>
				ctx.db
					.query('adminNotificationPreferences')
					.withIndex('by_user', (q) => q.eq('userId', admin.id))
					.first()
			);
		await t.mutation(internal.admin.notificationPreferences.mutations.syncAllAdminPreferences, {});
		expect((await preference())?.isAdminUser).toBe(true);

		await expect(close(await signedIn(t, admin.id))).resolves.toEqual({ ok: true });
		expect((await preference())?.isAdminUser).toBe(false);

		await drain(t);
		await closeAccount(t, admin.id, Date.now() - REOPEN_COOLDOWN_MS);
		await expect(reopen(t, other.id, admin.id)).resolves.toEqual({ success: true });
		expect((await preference())?.isAdminUser).toBe(true);
	});
});

describe('deleting a closed account', () => {
	const deleted = async (closed: boolean) => {
		const t = harness();
		const user = await createUser(t, { password: PASSWORD });
		const now = Date.now();
		const { messageId, threadId } = await t.run(async (ctx) => {
			await ctx.db.insert('passkeyNudgeDismissals', { userId: user.id, deferredUntil: now });
			await ctx.db.insert('accountActivity', { userId: user.id, lastActiveAt: now });
			await ctx.db.insert('oauthConnectionUses', {
				userId: user.id,
				clientId: 'client',
				grant: 'grant',
				lastUsedAt: now
			});
			await ctx.db.insert('founderWelcomeEmails', {
				userId: user.id,
				signupEmail: user.email,
				status: 'sent',
				createdAt: now
			});
			if (!closed) await raiseEpoch(ctx.db, user.id);
			return {
				messageId: await ctx.db.insert('messages', {
					userId: user.id,
					body: 'Hello',
					quotaSettledAt: now
				}),
				threadId: await ctx.db.insert('supportThreads', {
					threadId: 'thread',
					userId: user.id,
					status: 'open',
					firstUserMessageAt: now,
					createdAt: now,
					updatedAt: now
				})
			};
		});
		await signedIn(t, user.id);
		if (closed) {
			await expect(close(await signedIn(t, user.id))).resolves.toEqual({ ok: true });
			await drain(t);
		}
		expect(await epoch(t, user.id)).toBe(1);

		const result = await t.run((ctx) => deleteTestUser(ctx, { email: user.email, secret: '' }));
		await drain(t);

		const owned = Object.fromEntries(
			Object.entries(await appRows(t)).map(([table, rows]) => [
				table,
				(rows as Array<Record<string, unknown>>).filter((row) =>
					Object.values(row).includes(user.id)
				).length
			])
		);
		const journey = await t.run(async (ctx) => {
			const message = await ctx.db.get('messages', messageId);
			const thread = await ctx.db.get('supportThreads', threadId);
			return {
				message: message ? (message.quotaSettledAt ?? 'cleared') : 'deleted',
				thread: thread ? (thread.firstUserMessageAt ?? 'cleared') : 'deleted'
			};
		});
		return {
			result: { ...result, deletedEmail: undefined, sessionsDeleted: undefined },
			accounts: await rawRows(t, 'account', 'userId', user.id),
			user: await rawRows(t, 'user', '_id', user.id),
			epoch: await epoch(t, user.id),
			journey,
			owned
		};
	};

	it('erases a closed account like an open one', async () => {
		const open = await deleted(false);
		expect(open).toMatchObject({
			accounts: [],
			user: [],
			epoch: 0,
			journey: { message: 'cleared', thread: 'cleared' }
		});
		expect(open.owned).toMatchObject({
			accountActivity: 0,
			founderWelcomeEmails: 0,
			oauthConnectionUses: 0,
			passkeyNudgeDismissals: 0,
			messages: 1,
			supportThreads: 1
		});
		expect(await deleted(true)).toEqual(open);
	});
});
