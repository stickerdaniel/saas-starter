import type { GenericCtx } from '@convex-dev/better-auth';
import { requireRunMutationCtx } from '@convex-dev/better-auth/utils';
import { BASE_ERROR_CODES, type AuthContext, type BetterAuthPlugin } from 'better-auth';
import {
	APIError,
	changePassword,
	createAuthEndpoint,
	getIP,
	resetPassword
} from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { parseUserOutput } from 'better-auth/db';
import { createFunctionHandle } from 'convex/server';
import { components, internal } from '../convex/_generated/api';
import type { DataModel } from '../convex/_generated/dataModel';
import type { MutationCtx } from '../convex/_generated/server';
import { isClosed } from './account/lifecycle';

type InternalAdapter = AuthContext['internalAdapter'];

type PasswordLimits = Pick<
	AuthContext['password']['config'],
	'minPasswordLength' | 'maxPasswordLength'
>;

type ResetRejection = 'INVALID_TOKEN' | 'USER_NOT_FOUND';

type ChangeOutcome = { rejection: 'UNAUTHORIZED' | 'INVALID_PASSWORD' } | { token: string | null };

type PasswordChange = {
	sessionToken: string;
	verifiedHash: string;
	passwordHash: string;
	rotateSession: { ipAddress: string; userAgent: string } | null;
};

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

const UNAUTHORIZED = { message: 'Unauthorized', code: 'UNAUTHORIZED' };

function assertPasswordLength(limits: PasswordLimits, password: string) {
	if (password.length < limits.minPasswordLength) {
		throw APIError.from('BAD_REQUEST', BASE_ERROR_CODES.PASSWORD_TOO_SHORT);
	}
	assertPasswordNotTooLong(limits, password);
}

function assertPasswordNotTooLong(limits: PasswordLimits, password: string) {
	if (password.length > limits.maxPasswordLength) {
		throw APIError.from('BAD_REQUEST', BASE_ERROR_CODES.PASSWORD_TOO_LONG);
	}
}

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

/**
 * Deletes up to one batch of a user's sessions created at or before the cutoff,
 * revokes their OAuth tokens, and schedules the next batch in the same
 * transaction when more remain.
 */
export async function revokeSessionBatch(ctx: MutationCtx, revocation: SessionRevocation) {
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
		onDeleteHandle: await createFunctionHandle(internal.auth.onDelete)
	});
	if (ids.length > 0) {
		for (const model of ['oauthAccessToken', 'oauthRefreshToken'] as const) {
			await revokeSessionTokenPage(ctx, { model, sessionIds: ids, cursor: null });
		}
	}
	if (!isDone) await ctx.scheduler.runAfter(0, internal.auth.revokeSessions, revocation);
}

/**
 * Spends the reset token, ends the user's sessions and writes the credential
 * in one transaction, so a failure in any step leaves the link usable.
 */
export async function completePasswordReset(
	ctx: MutationCtx,
	internalAdapter: InternalAdapter,
	{ identifier, passwordHash }: { identifier: string; passwordHash: string }
): Promise<ResetRejection | null> {
	const presented = await internalAdapter.findVerificationValue(identifier);
	const holder =
		presented &&
		(await ctx.runQuery(components.betterAuth.adapter.findOne, {
			model: 'user',
			where: [{ field: '_id', operator: 'eq', value: presented.value }],
			select: ['closedAt']
		}));
	if (holder && isClosed(holder)) return 'INVALID_TOKEN';
	const verification = await internalAdapter.consumeVerificationValue(identifier);
	if (!verification) return 'INVALID_TOKEN';
	const userId = verification.value;
	if (!(await internalAdapter.findUserById(userId))) return 'USER_NOT_FOUND';
	await revokeSessionBatch(ctx, { userId, createdAtOrBefore: Date.now() });
	if (await internalAdapter.findCredentialAccount(userId)) {
		await internalAdapter.updatePassword(userId, passwordHash);
	} else {
		await internalAdapter.createAccount({
			userId,
			providerId: 'credential',
			accountId: userId,
			password: passwordHash
		});
	}
	return null;
}

/**
 * Writes a changed password only while the session is alive and the stored
 * hash is the one the current password was checked against.
 */
export async function commitPasswordChange(
	ctx: MutationCtx,
	internalAdapter: InternalAdapter,
	args: PasswordChange
): Promise<ChangeOutcome> {
	const current = await internalAdapter.findSession(args.sessionToken);
	if (!current || new Date(current.session.expiresAt).getTime() <= Date.now()) {
		return { rejection: 'UNAUTHORIZED' };
	}
	const userId = current.user.id;
	const account = await internalAdapter.findCredentialAccount(userId);
	if (!account || account.password !== args.verifiedHash) return { rejection: 'INVALID_PASSWORD' };
	await internalAdapter.updateAccount(account.id, { password: args.passwordHash });
	if (!args.rotateSession) return { token: null };
	const created = await internalAdapter.createSession(userId, undefined, args.rotateSession);
	await revokeSessionBatch(ctx, {
		userId,
		createdAtOrBefore: Date.now(),
		keepToken: created.token
	});
	return { token: created.token };
}

const runPasswordReset = (
	ctx: GenericCtx<DataModel>,
	args: { identifier: string; passwordHash: string }
): Promise<ResetRejection | null> =>
	requireRunMutationCtx(ctx).runMutation(internal.auth.completePasswordReset, args);

const runPasswordChange = (
	ctx: GenericCtx<DataModel>,
	args: PasswordChange
): Promise<ChangeOutcome> =>
	requireRunMutationCtx(ctx).runMutation(internal.auth.commitPasswordChange, args);

/**
 * Replaces Better Auth's reset and change endpoints, whose writes commit one
 * by one on the Convex adapter. Each keeps its checks, hashing and response
 * here and commits its writes through one internal mutation.
 */
export const passwordCommit = (ctx: GenericCtx<DataModel>) =>
	({
		id: 'password-commit',
		endpoints: {
			resetPassword: createAuthEndpoint(
				resetPassword.path,
				resetPassword.options,
				async (endpointCtx) => {
					const token = endpointCtx.body.token || endpointCtx.query?.token;
					if (!token) throw APIError.from('BAD_REQUEST', BASE_ERROR_CODES.INVALID_TOKEN);
					const { newPassword } = endpointCtx.body;
					const { internalAdapter, password } = endpointCtx.context;
					assertPasswordLength(password.config, newPassword);
					const identifier = `reset-password:${token}`;
					const verification = await internalAdapter.findVerificationValue(identifier);
					if (!verification || verification.expiresAt < new Date()) {
						throw APIError.from('BAD_REQUEST', BASE_ERROR_CODES.INVALID_TOKEN);
					}
					const user = await internalAdapter.findUserById(verification.value);
					if (!user) throw APIError.from('BAD_REQUEST', BASE_ERROR_CODES.USER_NOT_FOUND);
					const rejection = await runPasswordReset(ctx, {
						identifier,
						passwordHash: await password.hash(newPassword)
					});
					if (rejection) throw APIError.from('BAD_REQUEST', BASE_ERROR_CODES[rejection]);
					await endpointCtx.context.options.emailAndPassword?.onPasswordReset?.(
						{ user },
						endpointCtx.request
					);
					return endpointCtx.json({ status: true });
				}
			),
			changePassword: createAuthEndpoint(
				changePassword.path,
				changePassword.options,
				async (endpointCtx) => {
					const { newPassword, currentPassword, revokeOtherSessions } = endpointCtx.body;
					const { session, internalAdapter, password, options } = endpointCtx.context;
					assertPasswordLength(password.config, newPassword);
					assertPasswordNotTooLong(password.config, currentPassword);
					const account = await internalAdapter.findCredentialAccount(session.user.id);
					if (!account?.password) {
						throw APIError.from('BAD_REQUEST', BASE_ERROR_CODES.CREDENTIAL_ACCOUNT_NOT_FOUND);
					}
					const passwordHash = await password.hash(newPassword);
					if (!(await password.verify({ hash: account.password, password: currentPassword }))) {
						throw APIError.from('BAD_REQUEST', BASE_ERROR_CODES.INVALID_PASSWORD);
					}
					const headers = endpointCtx.request?.headers ?? endpointCtx.headers;
					const outcome = await runPasswordChange(ctx, {
						sessionToken: session.session.token,
						verifiedHash: account.password,
						passwordHash,
						rotateSession: revokeOtherSessions
							? {
									ipAddress: (headers && getIP(headers, options)) || '',
									userAgent: headers?.get('user-agent') || ''
								}
							: null
					});
					if ('rejection' in outcome) {
						throw outcome.rejection === 'UNAUTHORIZED'
							? APIError.from('UNAUTHORIZED', UNAUTHORIZED)
							: APIError.from('BAD_REQUEST', BASE_ERROR_CODES.INVALID_PASSWORD);
					}
					if (outcome.token) {
						const created = await internalAdapter.findSession(outcome.token);
						if (!created) throw APIError.from('UNAUTHORIZED', UNAUTHORIZED);
						await setSessionCookie(endpointCtx, { session: created.session, user: session.user });
					}
					return endpointCtx.json({
						token: outcome.token,
						user: parseUserOutput(options, session.user)
					});
				}
			)
		}
	}) satisfies BetterAuthPlugin;
