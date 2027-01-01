import type { GenericCtx } from '@convex-dev/better-auth';
import type {
	DataModelFromSchemaDefinition,
	FunctionReference,
	GenericMutationCtx
} from 'convex/server';
import { ConvexError } from 'convex/values';
import { components } from '../../convex/_generated/api';
import type { DataModel } from '../../convex/_generated/dataModel';
import type authSchema from '../../convex-components/betterAuth/schema';

/**
 * Account lifecycle. A user is closed while `user.closedAt` holds a number; an
 * absent or null field reads as open. Closure never touches the ban fields.
 *
 * A session is live only when its user exists and is open and, for an
 * impersonation session, the admin in `impersonatedBy` exists and is open too.
 */

type LifecycleUser = { closedAt?: number | null };
export type AuthUser = DataModelFromSchemaDefinition<typeof authSchema>['user']['document'];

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

export const isOpenUser = async (ctx: ComponentReader, userId: string) => {
	const user = await readUser(ctx, userId);
	return user !== null && !isClosed(user);
};

export const ACCOUNT_CLOSED = 'account_closed';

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
