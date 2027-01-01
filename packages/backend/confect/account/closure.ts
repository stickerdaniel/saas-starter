import { createFunctionHandle } from 'convex/server';
import { components, internal } from '../../convex/_generated/api';
import type { MutationCtx, QueryCtx } from '../../convex/_generated/server';
import { deactivateAdminPreferencesHelper } from '../admin/notificationPreferences/helpers';
import { raiseEpoch } from '../oauth/grants';
import type { AccountClosureHook } from './closureHooks';
import { isClosed } from './lifecycle';
import { REOPEN_COOLDOWN_MS } from './reopenCooldown';

/**
 * Closing and reopening an account. The closing transaction writes
 * `closedAt` and schedules the cleanup chain; it deletes nothing itself. The
 * lifecycle boundary in `lifecycle.ts` holds from its commit on, whether or
 * not cleanup has run.
 */

/** Rows a pass deletes from a set without a delete trigger. */
const CLEANUP_PAGE = 500;
/**
 * Rows a pass deletes from a session set. Each deleted session runs the
 * component's delete trigger as its own nested mutation.
 */
const TRIGGERED_CLEANUP_PAGE = 50;
const ADMIN_PAGE = 100;
const ADMIN_PAGES = 10;

type Reader = Pick<MutationCtx, 'runQuery'>;

type CallerSession = {
	_id: string;
	token: string;
	userId: string;
	createdAt: number;
	expiresAt: number;
	impersonatedBy?: string | null;
};

/**
 * The caller's session row. Reads the row itself: Better Auth's session
 * endpoint signs a Convex JWT in an after hook and can create a signing key,
 * a write a mutation check must not make.
 */
export const callerSession = async (ctx: Reader & Pick<QueryCtx, 'auth'>) => {
	const sessionId = (await ctx.auth.getUserIdentity())?.sessionId;
	return typeof sessionId === 'string'
		? ((await ctx.runQuery(components.betterAuth.adapter.findOne, {
				model: 'session',
				where: [{ field: '_id', operator: 'eq', value: sessionId }]
			})) as CallerSession | null)
		: null;
};

type AdminPage = {
	page: Array<{ _id: string; closedAt?: number | null }>;
	isDone: boolean;
	continueCursor: string;
};

/**
 * Whether an open admin other than `userId` exists. Reads at most
 * `ADMIN_PAGES` pages of admins and answers no when it reaches that cap, so
 * a transition that would leave no open admin is refused.
 */
export const otherOpenAdminExists = async (ctx: Reader, userId: string) => {
	let cursor: string | null = null;
	for (let page = 0; page < ADMIN_PAGES; page++) {
		const result = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
			model: 'user',
			where: [{ field: 'role', operator: 'eq', value: 'admin' }],
			paginationOpts: { cursor, numItems: ADMIN_PAGE }
		})) as AdminPage;
		if (result.page.some((admin) => admin._id !== userId && !isClosed(admin))) return true;
		if (result.isDone) return false;
		cursor = result.continueCursor;
	}
	return false;
};

const eq = <Field extends string>(field: Field, value: string) => ({
	field,
	operator: 'eq' as const,
	value
});

/**
 * The rows cleanup deletes, in the order it empties them. A closed user gets
 * no new row in the first five sets, so each only shrinks. Only `session`
 * has a delete trigger, the impersonation audit, so only the session sets
 * pass the trigger handle.
 */
const cleanupSets = (userId: string) => [
	{ model: 'session' as const, where: [eq('userId', userId)], triggered: true },
	{ model: 'session' as const, where: [eq('impersonatedBy', userId)], triggered: true },
	{ model: 'oauthConsent' as const, where: [eq('userId', userId)], triggered: false },
	{ model: 'oauthAccessToken' as const, where: [eq('userId', userId)], triggered: false },
	{ model: 'oauthRefreshToken' as const, where: [eq('userId', userId)], triggered: false },
	{
		model: 'verification' as const,
		triggered: false,
		where: [
			eq('value', userId),
			{ field: 'identifier', operator: 'starts_with' as const, value: 'reset-password:' }
		]
	}
];

type CleanupSet = ReturnType<typeof cleanupSets>[number];

/**
 * The component validates `where` per model, and a cleanup set's model and
 * fields vary together, which the argument union cannot correlate.
 */
type ComponentArgs<Name extends 'findOne' | 'deleteMany'> =
	(typeof components.betterAuth.adapter)[Name]['_args'];

const firstPendingSet = async (ctx: Reader, userId: string): Promise<CleanupSet | null> => {
	for (const set of cleanupSets(userId)) {
		const row = await ctx.runQuery(components.betterAuth.adapter.findOne, {
			model: set.model,
			where: set.where,
			select: ['_id']
		} as ComponentArgs<'findOne'>);
		if (row !== null) return set;
	}
	return null;
};

/** Whether any session, consent, token or reset row of the user remains. */
export const cleanupPending = async (ctx: Reader, userId: string) =>
	(await firstPendingSet(ctx, userId)) !== null;

const readClosedAt = async (ctx: Reader, userId: string) => {
	const user = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
		model: 'user',
		where: [eq('_id', userId)],
		select: ['closedAt']
	})) as { closedAt?: number | null } | null;
	return user && isClosed(user) ? user.closedAt : null;
};

/**
 * One cleanup pass: deletes one page from the first set with rows, then
 * schedules the next pass while any set has rows. A stale job for an open or
 * deleted user writes nothing; a pass that deletes nothing while rows remain
 * logs the stall and ends the chain.
 */
export const continueCleanup = async (ctx: MutationCtx, userId: string) => {
	if ((await readClosedAt(ctx, userId)) === null) return;
	const pending = await firstPendingSet(ctx, userId);
	if (!pending) return;
	const { ids } = await ctx.runMutation(components.betterAuth.adapter.deleteMany, {
		input: { model: pending.model, where: pending.where },
		paginationOpts: {
			cursor: null,
			numItems: pending.triggered ? TRIGGERED_CLEANUP_PAGE : CLEANUP_PAGE
		},
		...(pending.triggered
			? { onDeleteHandle: await createFunctionHandle(internal.auth.onDelete) }
			: {})
	} as ComponentArgs<'deleteMany'>);
	if (!(await cleanupPending(ctx, userId))) return;
	if (ids.length === 0) {
		console.error({ code: 'account_closure_cleanup_stalled' });
		return;
	}
	await ctx.scheduler.runAfter(0, internal.account.closure.continueCleanup, { userId });
};

/**
 * The closing transaction: `closedAt`, a new OAuth grant epoch, inactive
 * admin preferences, the fork's hooks in order, and the first cleanup pass.
 */
export const commitClosure = async (
	ctx: MutationCtx,
	user: { _id: string; role?: string | null },
	hooks: readonly AccountClosureHook[]
): Promise<number> => {
	const closedAt = Date.now();
	await ctx.runMutation(components.betterAuth.adapter.updateOne, {
		input: {
			model: 'user',
			where: [eq('_id', user._id)],
			update: { closedAt, updatedAt: closedAt }
		}
	});
	await raiseEpoch(ctx.db, user._id);
	if (user.role === 'admin') await deactivateAdminPreferencesHelper(ctx, user._id);
	for (const hook of hooks) await hook(ctx, { userId: user._id, closedAt });
	await ctx.scheduler.runAfter(0, internal.account.closure.continueCleanup, { userId: user._id });
	return closedAt;
};

export type ReopenRefusal = 'CLEANUP_PENDING' | 'REOPEN_TOO_EARLY';

/**
 * The reopening transaction for a closed user. Leftover rows restart the
 * cleanup chain; a closure younger than the cooldown waits.
 */
export const reopenRefusal = async (
	ctx: MutationCtx,
	user: { _id: string; closedAt: number }
): Promise<ReopenRefusal | null> => {
	if (await cleanupPending(ctx, user._id)) {
		await ctx.scheduler.runAfter(0, internal.account.closure.continueCleanup, {
			userId: user._id
		});
		return 'CLEANUP_PENDING';
	}
	if (Date.now() - user.closedAt < REOPEN_COOLDOWN_MS) return 'REOPEN_TOO_EARLY';
	return null;
};

export const writeReopen = async (ctx: MutationCtx, userId: string) => {
	const now = Date.now();
	await ctx.runMutation(components.betterAuth.adapter.updateOne, {
		input: {
			model: 'user',
			where: [eq('_id', userId)],
			update: { closedAt: null, updatedAt: now }
		}
	});
};
