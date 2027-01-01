import { createFunctionHandle } from 'convex/server';
import { components, internal } from '../../convex/_generated/api';
import type { MutationCtx } from '../../convex/_generated/server';

type SessionRevocation = {
	userId: string;
	createdAtOrBefore: number;
	keepToken?: string;
};

/**
 * Session rows one transaction deletes, expired rows included. A user with
 * more rows loses the rest in scheduled batches of this size, so a reset never
 * fails on the session count.
 */
export const SESSION_REVOCATION_BATCH = 500;

/**
 * OAuth token rows one transaction reads per token table. A session with more
 * unrevoked tokens has the rest revoked in scheduled pages of this size.
 */
export const OAUTH_TOKEN_BATCH = 500;

export type TokenRevocation = {
	model: 'oauthAccessToken' | 'oauthRefreshToken';
	sessionIds: string[];
	cursor: string | null;
};

/**
 * Marks one page of the OAuth tokens of ended sessions revoked, as the OAuth
 * provider's session delete hook does: every access token, and every refresh
 * token without `offline_access`. The hook needs an endpoint context, which a
 * mutation lacks, and the provider's back-channel logout has no targets while
 * `disableJwtPlugin` is set. Schedules the next page when more remain.
 */
export async function revokeSessionTokenPage(ctx: MutationCtx, revocation: TokenRevocation) {
	const { model, sessionIds, cursor } = revocation;
	const result: { page: unknown[]; continueCursor: string; isDone: boolean } = await ctx.runQuery(
		components.betterAuth.adapter.findMany,
		{
			model,
			where: [
				{ field: 'sessionId', operator: 'in', value: sessionIds },
				{ field: 'revoked', operator: 'eq', value: null }
			],
			paginationOpts: { cursor, numItems: OAUTH_TOKEN_BATCH }
		}
	);
	const tokenIds = (result.page as Array<{ _id: string; scopes: string[] }>)
		.filter((token) => model === 'oauthAccessToken' || !token.scopes.includes('offline_access'))
		.map((token) => token._id);
	if (tokenIds.length > 0) {
		await ctx.runMutation(components.betterAuth.adapter.updateMany, {
			input: {
				model,
				where: [{ field: '_id', operator: 'in', value: tokenIds }],
				update: { revoked: Date.now() }
			},
			paginationOpts: { cursor: null, numItems: tokenIds.length }
		});
	}
	if (!result.isDone) {
		await ctx.scheduler.runAfter(0, internal.auth.revokeSessionTokens, {
			model,
			sessionIds,
			cursor: result.continueCursor
		});
	}
}

const revokeTokensOfSessions = async (ctx: MutationCtx, sessionIds: string[]) => {
	if (sessionIds.length === 0) return;
	for (const model of ['oauthAccessToken', 'oauthRefreshToken'] as const) {
		await revokeSessionTokenPage(ctx, { model, sessionIds, cursor: null });
	}
};

/** Deletes one session of the user and revokes its OAuth tokens. */
export async function revokeSession(
	ctx: MutationCtx,
	{ userId, sessionId }: { userId: string; sessionId: string }
) {
	const { ids } = await ctx.runMutation(components.betterAuth.adapter.deleteMany, {
		input: {
			model: 'session',
			where: [
				{ field: '_id', operator: 'eq', value: sessionId },
				{ field: 'userId', operator: 'eq', value: userId }
			]
		},
		paginationOpts: { cursor: null, numItems: 1 },
		onDeleteHandle: await createFunctionHandle(internal.auth.onDelete)
	});
	await revokeTokensOfSessions(ctx, ids);
}

/**
 * Deletes up to one batch of a user's sessions created at or before the cutoff
 * and up to one of those in which the user impersonates others, revokes their
 * OAuth tokens, and schedules the next batch in the same transaction when more
 * remain.
 */
export async function revokeSessionBatch(ctx: MutationCtx, revocation: SessionRevocation) {
	const onDeleteHandle = await createFunctionHandle(internal.auth.onDelete);
	const { ids, isDone } = await ctx.runMutation(components.betterAuth.adapter.deleteMany, {
		input: {
			model: 'session',
			where: [
				{ field: 'userId', operator: 'eq', value: revocation.userId },
				{ field: 'createdAt', operator: 'lte', value: revocation.createdAtOrBefore },
				...(revocation.keepToken === undefined
					? []
					: [{ field: 'token' as const, operator: 'ne' as const, value: revocation.keepToken }])
			]
		},
		paginationOpts: { cursor: null, numItems: SESSION_REVOCATION_BATCH },
		onDeleteHandle
	});
	const impersonations = await ctx.runMutation(components.betterAuth.adapter.deleteMany, {
		input: {
			model: 'session',
			where: [
				{ field: 'impersonatedBy', operator: 'eq', value: revocation.userId },
				{ field: 'createdAt', operator: 'lte', value: revocation.createdAtOrBefore }
			]
		},
		paginationOpts: { cursor: null, numItems: SESSION_REVOCATION_BATCH },
		onDeleteHandle
	});
	await revokeTokensOfSessions(ctx, [...ids, ...impersonations.ids]);
	if (!isDone || !impersonations.isDone) {
		await ctx.scheduler.runAfter(0, internal.auth.revokeSessions, revocation);
	}
}
