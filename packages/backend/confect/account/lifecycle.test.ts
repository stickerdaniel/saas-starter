// @vitest-environment node
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { APIError } from 'better-auth/api';
import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components, internal } from '../../convex/_generated/api';
import { authComponent, authContext } from '../authServer';
import { autumn } from '../autumn';
import { getSupportOwnerIdentity } from '../support/ownership';
import {
	ACCOUNT_CLOSED,
	GRANT_CLOSED,
	HOUR,
	PASSWORD,
	closeAccount,
	createSession,
	createUser,
	harness,
	rawInsert,
	rawRows,
	stubAuthEnv,
	type Harness
} from './lifecycle.fixtures';

type AuthContext = Awaited<ReturnType<typeof authContext>>;
type Adapter = AuthContext['adapter'];

beforeEach(() => {
	stubAuthEnv();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

const outcome = (error: unknown) =>
	error instanceof APIError
		? { status: error.status, body: error.body }
		: { unmapped: error instanceof ConvexError ? error.data : String(error) };

/** Runs one write through Better Auth's configured database adapter and reports how it ended. */
const attempt = (t: Harness, write: (adapter: Adapter) => Promise<unknown>) =>
	t.run(async (ctx) => {
		const { adapter } = await authContext(ctx);
		return await write(adapter).then(() => ({ written: true }), outcome);
	});

const date = (offset = 0) => new Date(Date.now() + offset);

/** Better Auth's own transaction scope, from the copy of `@better-auth/core` that `better-auth` loads. */
const betterAuthContext = async () => {
	const fromBetterAuth = createRequire(createRequire(import.meta.url).resolve('better-auth'));
	return (await import(
		pathToFileURL(fromBetterAuth.resolve('@better-auth/core/context')).href
	)) as {
		runWithTransaction: <R>(adapter: Adapter, fn: () => Promise<R>) => Promise<R>;
	};
};

describe('write admission for a closed account', () => {
	it('refuses a session insert', async () => {
		const t = harness();
		const user = await createUser(t);
		await closeAccount(t, user.id);
		const result = await attempt(t, (adapter) =>
			adapter.create({
				model: 'session',
				data: {
					userId: user.id,
					token: 'closed',
					expiresAt: date(HOUR),
					createdAt: date(),
					updatedAt: date()
				}
			})
		);
		expect(result).toMatchObject(ACCOUNT_CLOSED);
		expect(await rawRows(t, 'session', 'userId', user.id)).toEqual([]);
	});

	it('refuses an impersonation session whose admin is closed', async () => {
		const t = harness();
		const target = await createUser(t);
		const admin = await createUser(t, { role: 'admin' });
		await closeAccount(t, admin.id);
		const result = await attempt(t, (adapter) =>
			adapter.create({
				model: 'session',
				data: {
					userId: target.id,
					impersonatedBy: admin.id,
					token: 'impersonation',
					expiresAt: date(HOUR),
					createdAt: date(),
					updatedAt: date()
				}
			})
		);
		expect(result).toMatchObject(ACCOUNT_CLOSED);
		expect(await rawRows(t, 'session', 'userId', target.id)).toEqual([]);
	});

	it('refuses a consent at the current epoch', async () => {
		const t = harness();
		const user = await createUser(t);
		await closeAccount(t, user.id);
		const result = await attempt(t, (adapter) =>
			adapter.create({
				model: 'oauthConsent',
				data: {
					clientId: 'client',
					userId: user.id,
					referenceId: '0',
					scopes: ['mcp:read'],
					createdAt: date(),
					updatedAt: date()
				}
			})
		);
		expect(result).toEqual(GRANT_CLOSED);
		expect(await rawRows(t, 'oauthConsent', 'userId', user.id)).toEqual([]);
	});

	it('refuses a consent update', async () => {
		const t = harness();
		const user = await createUser(t);
		const consentId = await rawInsert(t, 'oauthConsent', {
			clientId: 'client',
			userId: user.id,
			referenceId: '0',
			scopes: ['mcp:read']
		});
		await closeAccount(t, user.id);
		const result = await attempt(t, (adapter) =>
			adapter.update({
				model: 'oauthConsent',
				where: [{ field: 'id', value: consentId }],
				update: { scopes: ['mcp:read', 'mcp:write'] }
			})
		);
		expect(result).toEqual(GRANT_CLOSED);
		expect((await rawRows(t, 'oauthConsent', 'userId', user.id))[0]?.scopes).toEqual(['mcp:read']);
	});

	it('refuses an access token', async () => {
		const t = harness();
		const user = await createUser(t);
		await closeAccount(t, user.id);
		const result = await attempt(t, (adapter) =>
			adapter.create({
				model: 'oauthAccessToken',
				data: {
					token: 'access',
					clientId: 'client',
					userId: user.id,
					referenceId: '0',
					scopes: ['mcp:read'],
					expiresAt: date(HOUR),
					createdAt: date()
				}
			})
		);
		expect(result).toEqual(GRANT_CLOSED);
		expect(await rawRows(t, 'oauthAccessToken', 'userId', user.id)).toEqual([]);
	});

	it('refuses a refresh token backed by a current consent', async () => {
		const t = harness();
		const user = await createUser(t);
		await rawInsert(t, 'oauthConsent', {
			clientId: 'client',
			userId: user.id,
			referenceId: '0',
			scopes: ['mcp:read', 'offline_access']
		});
		await closeAccount(t, user.id);
		const result = await attempt(t, (adapter) =>
			adapter.create({
				model: 'oauthRefreshToken',
				data: {
					token: 'refresh',
					clientId: 'client',
					userId: user.id,
					referenceId: '0',
					scopes: ['mcp:read', 'offline_access'],
					expiresAt: date(HOUR),
					createdAt: date()
				}
			})
		);
		expect(result).toEqual(GRANT_CLOSED);
		expect(await rawRows(t, 'oauthRefreshToken', 'userId', user.id)).toEqual([]);
	});

	it('refuses linking a provider account', async () => {
		const t = harness();
		const user = await createUser(t);
		await closeAccount(t, user.id);
		const result = await attempt(t, (adapter) =>
			adapter.create({
				model: 'account',
				data: {
					userId: user.id,
					providerId: 'github',
					accountId: 'github-1',
					createdAt: date(),
					updatedAt: date()
				}
			})
		);
		expect(result).toMatchObject(ACCOUNT_CLOSED);
		expect(await rawRows(t, 'account', 'userId', user.id)).toEqual([]);
	});

	it.each(['update', 'updateMany'] as const)(
		'refuses a credential change through %s',
		async (method) => {
			const t = harness();
			const user = await createUser(t, { password: PASSWORD });
			const [before] = await rawRows(t, 'account', 'userId', user.id);
			await closeAccount(t, user.id);
			const write = {
				model: 'account',
				where: [{ field: 'userId', value: user.id }],
				update: { password: 'replaced' }
			};
			const result = await attempt(t, (adapter) =>
				method === 'update' ? adapter.update(write) : adapter.updateMany(write)
			);
			expect(result).toMatchObject(ACCOUNT_CLOSED);
			expect(await rawRows(t, 'account', 'userId', user.id)).toEqual([before]);
		}
	);

	it('refuses registering a passkey', async () => {
		const t = harness();
		const user = await createUser(t);
		await closeAccount(t, user.id);
		const result = await attempt(t, (adapter) =>
			adapter.create({
				model: 'passkey',
				data: {
					userId: user.id,
					publicKey: 'key',
					credentialID: 'credential',
					counter: 0,
					deviceType: 'singleDevice',
					backedUp: false,
					createdAt: date()
				}
			})
		);
		expect(result).toMatchObject(ACCOUNT_CLOSED);
		expect(await rawRows(t, 'passkey', 'userId', user.id)).toEqual([]);
	});

	it.each([
		['name', { name: 'Eve' }],
		['email', { email: 'eve@closure.test' }],
		['emailVerified', { emailVerified: true }],
		['image', { image: 'https://closure.test/eve.png' }]
	] as const)('refuses a change of %s', async (_field, update) => {
		const t = harness();
		const user = await createUser(t, { emailVerified: false });
		await closeAccount(t, user.id);
		const [before] = await rawRows(t, 'user', '_id', user.id);
		const result = await attempt(t, (adapter) =>
			adapter.update({ model: 'user', where: [{ field: 'id', value: user.id }], update })
		);
		expect(result).toMatchObject(ACCOUNT_CLOSED);
		expect(await rawRows(t, 'user', '_id', user.id)).toEqual([before]);
	});

	it('admits locale, ban and lifecycle writes and a client credentials token', async () => {
		const t = harness();
		const user = await createUser(t);
		await closeAccount(t, user.id);
		const writes = await t.run(async (ctx) => {
			const { adapter } = await authContext(ctx);
			await adapter.update({
				model: 'user',
				where: [{ field: 'id', value: user.id }],
				update: { locale: 'de', banned: true, banReason: 'spam' }
			});
			await adapter.create({
				model: 'oauthAccessToken',
				data: { token: 'machine', clientId: 'client', scopes: ['mcp:read'], createdAt: date() }
			});
			return 'written';
		});
		expect(writes).toBe('written');
		expect((await rawRows(t, 'user', '_id', user.id))[0]).toMatchObject({
			locale: 'de',
			banned: true,
			closedAt: expect.any(Number)
		});
		expect(await rawRows(t, 'oauthAccessToken', 'token', 'machine')).toHaveLength(1);
	});

	it('admits the same writes for an open account', async () => {
		const t = harness();
		const user = await createUser(t, { password: PASSWORD });
		const result = await attempt(t, async (adapter) => {
			await adapter.create({
				model: 'session',
				data: {
					userId: user.id,
					token: 'open',
					expiresAt: date(HOUR),
					createdAt: date(),
					updatedAt: date()
				}
			});
			await adapter.create({
				model: 'account',
				data: {
					userId: user.id,
					providerId: 'github',
					accountId: 'gh',
					createdAt: date(),
					updatedAt: date()
				}
			});
			await adapter.updateMany({
				model: 'account',
				where: [{ field: 'userId', value: user.id }],
				update: { scope: 'read' }
			});
			await adapter.update({
				model: 'user',
				where: [{ field: 'id', value: user.id }],
				update: { name: 'Eve' }
			});
		});
		expect(result).toEqual({ written: true });
		expect(await rawRows(t, 'account', 'userId', user.id)).toHaveLength(2);
		expect((await rawRows(t, 'user', '_id', user.id))[0]?.name).toBe('Eve');
	});
});

describe('transaction scopes', () => {
	it('hand the guarded adapter to the callback', async () => {
		const t = harness();
		const user = await createUser(t);
		const session = await createSession(t, user.id);
		await closeAccount(t, user.id);
		const result = await t.run(async (ctx) => {
			const { adapter } = await authContext(ctx);
			return await adapter.transaction(async (trx) => {
				const read = await trx.findOne({
					model: 'session',
					where: [{ field: 'token', value: session.token }]
				});
				const write = await trx
					.create({
						model: 'session',
						data: {
							userId: user.id,
							token: 'trx',
							expiresAt: date(HOUR),
							createdAt: date(),
							updatedAt: date()
						}
					})
					.then(() => ({ written: true }), outcome);
				return { read, write };
			});
		});
		expect(result.read).toBeNull();
		expect(result.write).toMatchObject(ACCOUNT_CLOSED);
		expect(await rawRows(t, 'session', 'userId', user.id)).toHaveLength(1);
	});

	it('guard reads and writes of Better Auth inside its transaction scope', async () => {
		const t = harness();
		const open = await createUser(t);
		const closed = await createUser(t);
		const openSession = await createSession(t, open.id);
		const closedSession = await createSession(t, closed.id);
		await closeAccount(t, closed.id);
		const { runWithTransaction } = await betterAuthContext();
		const result = await t.run(async (ctx) => {
			const { adapter, internalAdapter } = await authContext(ctx);
			return await runWithTransaction(adapter, async () => ({
				openRead: (await internalAdapter.findSession(openSession.token))?.session.token,
				closedRead: await internalAdapter.findSession(closedSession.token),
				closedWrite: await internalAdapter
					.createSession(closed.id)
					.then(() => ({ written: true }), outcome)
			}));
		});
		expect(result.openRead).toBe(openSession.token);
		expect(result.closedRead).toBeNull();
		expect(result.closedWrite).toMatchObject(ACCOUNT_CLOSED);
		expect(await rawRows(t, 'session', 'userId', closed.id)).toHaveLength(1);
	});
});

describe('read guard of the adapter', () => {
	const find = (t: Harness, read: (adapter: Adapter) => Promise<unknown>) =>
		t.run(async (ctx) => await read((await authContext(ctx)).adapter));

	it('drops a closed account’s session even when the projection omits its owner', async () => {
		const t = harness();
		const open = await createUser(t);
		const closed = await createUser(t);
		const openSession = await createSession(t, open.id);
		const closedSession = await createSession(t, closed.id);
		await closeAccount(t, closed.id);
		const projected = (token: string) =>
			find(t, (adapter) =>
				adapter.findOne({
					model: 'session',
					where: [{ field: 'token', value: token }],
					select: ['token']
				})
			);
		expect(await projected(closedSession.token)).toBeNull();
		expect(await projected(openSession.token)).toEqual({ token: openSession.token });
	});

	it.each([
		['every field', undefined],
		['a projection without the owner', ['token']]
	])('keeps only live rows of a mixed findMany with %s', async (_label, select) => {
		const t = harness();
		const open = await createUser(t);
		const closed = await createUser(t);
		await createSession(t, open.id, { token: 'open-a' });
		await createSession(t, closed.id, { token: 'closed-a' });
		await createSession(t, open.id, { token: 'open-b' });
		await closeAccount(t, closed.id);
		const rows = (await find(t, (adapter) =>
			adapter.findMany({
				model: 'session',
				where: [{ field: 'expiresAt', operator: 'gt', value: date() }],
				select
			})
		)) as Array<{ token: string }>;
		expect(rows.map((row) => row.token).sort()).toEqual(['open-a', 'open-b']);
	});

	it('drops a token of a missing user and keeps a client credentials token', async () => {
		const t = harness();
		const ghost = await createUser(t);
		await rawInsert(t, 'oauthAccessToken', {
			token: 'orphan',
			clientId: 'client',
			userId: ghost.id,
			scopes: []
		});
		await rawInsert(t, 'oauthAccessToken', { token: 'machine', clientId: 'client', scopes: [] });
		await t.mutation(components.betterAuth.adapter.deleteOne, {
			input: { model: 'user', where: [{ field: '_id', operator: 'eq', value: ghost.id }] }
		});
		const token = (value: string) =>
			find(t, (adapter) =>
				adapter.findOne({ model: 'oauthAccessToken', where: [{ field: 'token', value }] })
			);
		expect(await token('machine')).toMatchObject({ token: 'machine' });
		expect(await token('orphan')).toBeNull();
	});

	it('drops an impersonation session of a closed admin and keeps the target’s own session', async () => {
		const t = harness();
		const target = await createUser(t);
		const admin = await createUser(t, { role: 'admin' });
		const own = await createSession(t, target.id);
		const impersonation = await createSession(t, target.id, { impersonatedBy: admin.id });
		await closeAccount(t, admin.id);
		const byToken = (token: string) =>
			find(t, (adapter) =>
				adapter.findOne({
					model: 'session',
					where: [{ field: 'token', value: token }],
					join: { user: true }
				})
			);
		expect(await byToken(impersonation.token)).toBeNull();
		expect(await byToken(own.token)).toMatchObject({ token: own.token });
	});

	type Shape = { select?: string[]; join?: Record<string, true | { limit: number }> };

	const read = async (adapter: Adapter, model: string, value: string, { select, join }: Shape) => {
		const query = () => ({
			model,
			where: [{ field: 'token', value }],
			join,
			select: select && [...select]
		});
		return { one: await adapter.findOne(query()), many: await adapter.findMany(query()) };
	};

	const projections = async (t: Harness) => {
		const target = await createUser(t);
		const admin = await createUser(t, { role: 'admin' });
		const closedAdmin = await createUser(t, { role: 'admin' });
		const closedUser = await createUser(t);
		const live = await createSession(t, target.id, { impersonatedBy: admin.id });
		const closedActor = await createSession(t, target.id, { impersonatedBy: closedAdmin.id });
		const closedOwner = await createSession(t, closedUser.id);
		const token = (value: string, userId?: string) =>
			rawInsert(t, 'oauthAccessToken', {
				token: value,
				clientId: 'client',
				scopes: [],
				...(userId ? { userId } : {})
			});
		await token('live-token', target.id);
		await token('closed-token', closedUser.id);
		await token('machine-token');
		await closeAccount(t, closedAdmin.id);
		await closeAccount(t, closedUser.id);

		const sessionShapes: Shape[] = [
			{},
			{ select: [] },
			{ select: ['token'] },
			{ join: { user: true } },
			{ select: [], join: { user: true } },
			{ select: ['token'], join: { user: true } },
			{ select: ['token'], join: { user: { limit: 1 } } }
		];
		const tokenShapes: Shape[] = [
			{},
			{ select: [] },
			{ select: ['token'] },
			{ select: [], join: { oauthClient: true } },
			{ select: ['token'], join: { user: true } }
		];
		return [
			...sessionShapes.map((shape) => ({
				model: 'session',
				shape,
				live: [live.token],
				closed: [closedActor.token, closedOwner.token]
			})),
			...tokenShapes.map((shape) => ({
				model: 'oauthAccessToken',
				shape,
				live: ['live-token', 'machine-token'],
				closed: ['closed-token']
			}))
		];
	};

	it('returns nothing for a closed owner or actor under any projection', async () => {
		const t = harness();
		const cases = await projections(t);
		await t.run(async (ctx) => {
			const auth = await authContext(ctx);
			const raw = authComponent.adapter(ctx)(auth.options);
			for (const { model, shape, closed } of cases) {
				for (const value of closed) {
					const label = `${model} ${JSON.stringify(shape)} ${value}`;
					const unguarded = await read(raw, model, value, shape);
					expect(unguarded.one, label).not.toBeNull();
					expect(unguarded.many, label).toHaveLength(1);
					expect(await read(auth.adapter, model, value, shape), label).toStrictEqual({
						one: null,
						many: []
					});
				}
			}
		});
	});

	it('returns the unguarded adapter’s shape for a live row', async () => {
		const t = harness();
		const cases = await projections(t);
		await t.run(async (ctx) => {
			const auth = await authContext(ctx);
			const raw = authComponent.adapter(ctx)(auth.options);
			for (const { model, shape, live } of cases) {
				for (const value of live) {
					const label = `${model} ${JSON.stringify(shape)} ${value}`;
					const unguarded = await read(raw, model, value, shape);
					expect(unguarded.one, label).not.toBeNull();
					expect(unguarded.many, label).toHaveLength(1);
					expect(await read(auth.adapter, model, value, shape), label).toStrictEqual(unguarded);
				}
			}
		});
	});
});

describe('caller resolution in Convex functions', () => {
	const signedIn = async (t: Harness, options: { role?: string } = {}) => {
		const user = await createUser(t, options);
		const session = await createSession(t, user.id);
		return { user, session, caller: t.withIdentity({ subject: user.id, sessionId: session.id }) };
	};

	const refusal = (call: Promise<unknown>) =>
		call.then(
			() => 'resolved',
			(error: unknown) => (error instanceof ConvexError ? error.data : String(error))
		);

	it('refuses RequireUser, RequireAdmin, VisitorAccess, actingUser and Autumn identify', async () => {
		const t = harness();
		const { user, caller } = await signedIn(t, { role: 'admin' });
		const threadId = await t.run(async (ctx) => {
			const thread = await ctx.runMutation(components.agent.threads.createThread, {
				userId: user.id
			});
			await ctx.db.insert('supportThreads', {
				threadId: thread._id,
				userId: user.id,
				status: 'open',
				lastMessage: 'Hello',
				createdAt: Date.now(),
				updatedAt: Date.now()
			});
			return thread._id;
		});
		const ownThreads = async () =>
			(
				await caller.query(api.support.threads.listThreads, {
					paginationOpts: { numItems: 10, cursor: null }
				})
			).page.map((thread) => thread._id);
		expect(await caller.query(api.users.viewer, {})).toMatchObject({ _id: user.id });
		expect(await caller.query(api.admin.queries.getUserCount, {})).toEqual(expect.any(Number));
		expect(await ownThreads()).toEqual([threadId]);
		await closeAccount(t, user.id);

		expect(await refusal(caller.query(api.users.viewer, {}))).toBe('Unauthenticated');
		expect(await refusal(caller.query(api.admin.queries.getUserCount, {}))).toBe('Unauthenticated');
		expect(await ownThreads()).toEqual([]);
		expect(await caller.run((ctx) => getSupportOwnerIdentity(ctx))).toBeNull();
		expect(await refusal(t.query(internal.users.viewerAs, { userId: user.id }))).toBe(
			'Unauthenticated'
		);
		const { identify } = (autumn as unknown as { options: { identify: (ctx: unknown) => unknown } })
			.options;
		expect(await refusal(caller.run(async (ctx) => await identify(ctx)))).toBe('Unauthenticated');
	});

	it('resolves nothing when the session belongs to another user', async () => {
		const t = harness();
		const owner = await signedIn(t);
		const other = await createUser(t);
		const forged = t.withIdentity({ subject: other.id, sessionId: owner.session.id });
		expect(await refusal(forged.query(api.users.viewer, {}))).toBe('Unauthenticated');
		expect(await owner.caller.query(api.users.viewer, {})).toMatchObject({ _id: owner.user.id });
	});

	it('refuses an impersonation session of a closed admin and keeps the target’s own', async () => {
		const t = harness();
		const target = await signedIn(t);
		const admin = await createUser(t, { role: 'admin' });
		const impersonation = await createSession(t, target.user.id, { impersonatedBy: admin.id });
		const impersonating = t.withIdentity({ subject: target.user.id, sessionId: impersonation.id });
		expect(await impersonating.query(api.users.viewer, {})).toMatchObject({ _id: target.user.id });
		await closeAccount(t, admin.id);
		expect(await refusal(impersonating.query(api.users.viewer, {}))).toBe('Unauthenticated');
		expect(await target.caller.query(api.users.viewer, {})).toMatchObject({ _id: target.user.id });
	});
});
