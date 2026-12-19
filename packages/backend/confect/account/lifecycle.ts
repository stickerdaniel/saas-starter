import type { GenericCtx } from '@convex-dev/better-auth';
import type { BetterAuthOptions, DBAdapter } from 'better-auth';
import { APIError } from 'better-auth/api';
import type {
	DataModelFromSchemaDefinition,
	FunctionReference,
	GenericMutationCtx
} from 'convex/server';
import { ConvexError } from 'convex/values';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import { components } from '../../convex/_generated/api';
import type { DataModel } from '../../convex/_generated/dataModel';
import type authSchema from '../../convex-components/betterAuth/schema';
import { convexErrorData } from '../utils/convexErrorData';

/**
 * Account lifecycle. A user is closed while `user.closedAt` holds a number; an
 * absent or null field reads as open. Closure never touches the ban fields.
 *
 * A session is live only when its user exists and is open and, for an
 * impersonation session, the admin in `impersonatedBy` exists and is open too.
 */

type LifecycleUser = { closedAt?: number | null };
type AuthUser = DataModelFromSchemaDefinition<typeof authSchema>['user']['document'];

export const isClosed = (user: LifecycleUser): boolean => typeof user.closedAt === 'number';

type ComponentReader = {
	runQuery: <Query extends FunctionReference<'query', 'public' | 'internal'>>(
		query: Query,
		args: Query['_args']
	) => Promise<Query['_returnType']>;
};

const readUser = async (ctx: ComponentReader, userId: string) =>
	(await ctx.runQuery(components.betterAuth.adapter.findOne, {
		model: 'user',
		where: [{ field: '_id', operator: 'eq', value: userId }],
		select: ['_id', 'closedAt']
	})) as { _id: string; closedAt?: number | null } | null;

const isOpenUser = async (ctx: ComponentReader, userId: string) => {
	const user = await readUser(ctx, userId);
	return user !== null && !isClosed(user);
};

const ACCOUNT_CLOSED = 'account_closed';

/** Refuses a closed user. A missing user is left to the caller's own checks. */
export const assertAccountOpen = async (ctx: ComponentReader, userId: string): Promise<void> => {
	const user = await readUser(ctx, userId);
	if (user && isClosed(user)) throw new ConvexError({ code: ACCOUNT_CLOSED });
};

type OwnedRow = { userId?: string | null };

/**
 * Write admission for a trigger, run in the transaction of the write: refuses
 * a row of a closed user. A row without `userId` (a client credentials token)
 * passes.
 */
export const admitOwnedRow = async (ctx: GenericMutationCtx<DataModel>, row: OwnedRow) => {
	if (row.userId) await assertAccountOpen(ctx, row.userId);
};

export const admitSession = async (
	ctx: GenericMutationCtx<DataModel>,
	session: { userId: string; impersonatedBy?: string | null }
) => {
	await assertAccountOpen(ctx, session.userId);
	if (session.impersonatedBy) await assertAccountOpen(ctx, session.impersonatedBy);
};

type IdentityFields = {
	name: string;
	email: string;
	emailVerified: boolean;
	image?: string | null;
	closedAt?: number | null;
};

/**
 * Refuses a change of name, email, emailVerified or image on a row that is
 * closed before and after the update with the same `closedAt`. Lifecycle
 * transitions, ban fields, role, locale and pendingVisitorId pass.
 */
export const assertIdentityUnchangedWhileClosed = (
	newUser: IdentityFields,
	oldUser: IdentityFields
) => {
	if (!isClosed(oldUser) || newUser.closedAt !== oldUser.closedAt) return;
	if (
		newUser.name !== oldUser.name ||
		newUser.email !== oldUser.email ||
		newUser.emailVerified !== oldUser.emailVerified ||
		(newUser.image ?? null) !== (oldUser.image ?? null)
	) {
		throw new ConvexError({ code: ACCOUNT_CLOSED });
	}
};

/**
 * The signed-in caller of a Convex function: identity, then the unexpired
 * session row of `identity.sessionId` whose `userId` is the JWT subject, then
 * the user. Returns nothing when that session is not live.
 */
export const resolveCaller = async (ctx: GenericCtx<DataModel>) => {
	const identity = await ctx.auth.getUserIdentity();
	if (!identity || typeof identity.sessionId !== 'string') return undefined;
	const session = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
		model: 'session',
		where: [
			{ field: '_id', operator: 'eq', value: identity.sessionId },
			{ field: 'expiresAt', operator: 'gt', value: Date.now() }
		],
		select: ['userId', 'impersonatedBy']
	})) as { userId: string; impersonatedBy?: string | null } | null;
	if (!session || session.userId !== identity.subject) return undefined;
	const user = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
		model: 'user',
		where: [{ field: '_id', operator: 'eq', value: identity.subject }]
	})) as AuthUser | null;
	if (!user || isClosed(user)) return undefined;
	if (session.impersonatedBy && !(await isOpenUser(ctx, session.impersonatedBy))) return undefined;
	return user;
};

const ClosureRejection = Schema.Struct({ code: Schema.Literal(ACCOUNT_CLOSED) });
const decodeClosureRejection = Schema.decodeUnknownOption(ClosureRejection);

const OAUTH_MODELS = new Set(['oauthConsent', 'oauthAccessToken', 'oauthRefreshToken']);

const asClosureError =
	(model: string) =>
	(error: unknown): never => {
		const closed = decodeClosureRejection(convexErrorData(error));
		if (Option.isNone(closed)) throw error;
		if (OAUTH_MODELS.has(model)) {
			throw new APIError('BAD_REQUEST', {
				error: 'invalid_grant',
				error_description: 'account closed'
			});
		}
		throw new APIError('FORBIDDEN', { code: 'ACCOUNT_CLOSED', message: 'This account is closed' });
	};

const OWNER_FIELDS: Record<string, readonly string[]> = {
	session: ['userId', 'impersonatedBy'],
	oauthAccessToken: ['userId'],
	oauthRefreshToken: ['userId']
};

type Row = Record<string, unknown>;
type Adapter = DBAdapter<BetterAuthOptions>;

/**
 * Better Auth's database adapter with the lifecycle boundary: reads of
 * `session`, `oauthAccessToken` and `oauthRefreshToken` drop every row that is
 * not live, and a trigger's `account_closed` refusal on create, update or
 * updateMany becomes an `APIError`; `mapCreateError` handles any other create
 * failure. Transactions hand the guarded adapter to their callback, because
 * the Convex adapter's transaction otherwise passes the unwrapped one. Every
 * other method passes through.
 */
export const lifecycleGuardedAdapter = (
	adapter: Adapter,
	mapCreateError: (error: unknown) => never
): Adapter => {
	const ownerOpen = async (userId: string, cache: Map<string, Promise<boolean>>) => {
		let open = cache.get(userId);
		if (!open) {
			open = adapter
				.findOne<LifecycleUser>({
					model: 'user',
					where: [{ field: 'id', value: userId }],
					select: ['id', 'closedAt']
				})
				.then((user) => user !== null && !isClosed(user));
			cache.set(userId, open);
		}
		return await open;
	};

	const isLive = async (
		model: string,
		row: Row,
		joinedUser: unknown,
		cache: Map<string, Promise<boolean>>
	) => {
		const userId = row.userId;
		if (userId === undefined || userId === null) return model !== 'session';
		if (typeof userId !== 'string') return false;
		const user =
			typeof joinedUser === 'object' && joinedUser !== null && !Array.isArray(joinedUser)
				? (joinedUser as LifecycleUser)
				: null;
		if (user ? isClosed(user) : !(await ownerOpen(userId, cache))) return false;
		const actor = row.impersonatedBy;
		return typeof actor !== 'string' || (await ownerOpen(actor, cache));
	};

	type Join = Record<string, unknown> | undefined;

	const joinsUser = (join: Join) => Boolean(join?.user);

	const widen = (owners: readonly string[], select: string[] | undefined, join: Join) => {
		const projected = select && (select.length > 0 || Object.values(join ?? {}).some(Boolean));
		if (!projected) return { select, added: [] as string[] };
		const kept = joinsUser(join) ? [...select, 'userId'] : select;
		const added = owners.filter((field) => !kept.includes(field));
		return { select: [...select, ...added], added };
	};

	const project = (row: Row, added: string[], keepKeys: boolean) => {
		if (added.length === 0) return row;
		const copy = { ...row };
		for (const field of added) {
			if (keepKeys) copy[field] = undefined;
			else delete copy[field];
		}
		return copy;
	};

	const guarded: Adapter = {
		...adapter,
		findOne: async <T>(input: Parameters<Adapter['findOne']>[0]) => {
			const owners = OWNER_FIELDS[input.model];
			if (!owners) return await adapter.findOne<T>(input);
			const { select, added } = widen(owners, input.select, input.join);
			const row = await adapter.findOne<Row>({ ...input, select });
			if (row === null) return null;
			const live = await isLive(
				input.model,
				row,
				joinsUser(input.join) ? row.user : undefined,
				new Map()
			);
			return live ? (project(row, added, false) as T) : null;
		},
		findMany: async <T>(input: Parameters<Adapter['findMany']>[0]) => {
			const owners = OWNER_FIELDS[input.model];
			if (!owners) return await adapter.findMany<T>(input);
			const { select, added } = widen(owners, input.select, input.join);
			const rows = await adapter.findMany<Row>({ ...input, select });
			const cache = new Map<string, Promise<boolean>>();
			const live = await Promise.all(
				rows.map((row) =>
					isLive(input.model, row, joinsUser(input.join) ? row.user : undefined, cache)
				)
			);
			return rows.filter((_, index) => live[index]).map((row) => project(row, added, true) as T);
		},
		create: async <T extends Record<string, unknown>, R = T>(
			input: Parameters<Adapter['create']>[0] & { data: Omit<T, 'id'> }
		) => await adapter.create<T, R>(input).catch(asClosureError(input.model)).catch(mapCreateError),
		update: async <T>(input: Parameters<Adapter['update']>[0]) =>
			await adapter.update<T>(input).catch(asClosureError(input.model)),
		updateMany: async (input: Parameters<Adapter['updateMany']>[0]) =>
			await adapter.updateMany(input).catch(asClosureError(input.model)),
		transaction: async (callback) => await adapter.transaction(() => callback(guarded))
	};
	return guarded;
};
