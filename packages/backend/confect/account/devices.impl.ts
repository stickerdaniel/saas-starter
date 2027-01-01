import { FunctionImpl, GroupImpl } from '../_generated/server';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { components } from '../../convex/_generated/api';
import { MutationCtx, QueryCtx } from '../_generated/services';
import RequireUserImpl from '../middleware/RequireUser.impl';
import { CurrentUser } from '../middleware/RequireUser.spec';
import { callerSession } from './closure';
import devices from './devices.spec';
import { revokeSession, revokeSessionBatch } from './sessionRevocation';

/** The newest sessions the list reads. "Sign out everywhere else" also ends older ones. */
const READ_SESSIONS = 100;

type SessionRow = {
	_id: string;
	updatedAt: number;
	expiresAt: number;
	userAgent?: string | null;
	impersonatedBy?: string | null;
};

const signedInSession = Effect.gen(function* () {
	const ctx = yield* MutationCtx;
	const session = yield* Effect.promise(() => callerSession(ctx));
	return session ?? (yield* Effect.die('RequireUser admits a caller only with a session row'));
});

export default GroupImpl.make(devices).pipe(
	Layer.provide([
		FunctionImpl.make(devices, 'list', () =>
			Effect.gen(function* () {
				const { _id: userId } = yield* CurrentUser;
				const ctx = yield* QueryCtx;
				const currentId = (yield* Effect.promise(() => callerSession(ctx)))?._id;
				const { page } = (yield* Effect.promise(() =>
					ctx.runQuery(components.betterAuth.adapter.findMany, {
						model: 'session',
						where: [{ field: 'userId', operator: 'eq', value: userId }],
						sortBy: { field: 'createdAt', direction: 'desc' },
						paginationOpts: { cursor: null, numItems: READ_SESSIONS }
					})
				)) as { page: SessionRow[] };
				return page
					.filter((session) => !session.impersonatedBy && session.expiresAt > Date.now())
					.map((session) => ({
						sessionId: session._id,
						userAgent: session.userAgent || null,
						lastUsedAt: session.updatedAt,
						isCurrent: session._id === currentId
					}))
					.toSorted(
						(a, b) => Number(b.isCurrent) - Number(a.isCurrent) || b.lastUsedAt - a.lastUsedAt
					);
			})
		),
		FunctionImpl.make(devices, 'signOut', ({ sessionId }) =>
			Effect.gen(function* () {
				const { _id: userId } = yield* CurrentUser;
				const ctx = yield* MutationCtx;
				const session = yield* signedInSession;
				if (session.impersonatedBy) {
					return { ok: false, code: 'IMPERSONATION_NOT_ALLOWED' } as const;
				}
				yield* Effect.promise(() => revokeSession(ctx, { userId, sessionId }));
				return { ok: true } as const;
			})
		),
		FunctionImpl.make(devices, 'signOutOthers', () =>
			Effect.gen(function* () {
				const { _id: userId } = yield* CurrentUser;
				const ctx = yield* MutationCtx;
				const session = yield* signedInSession;
				if (session.impersonatedBy) {
					return { ok: false, code: 'IMPERSONATION_NOT_ALLOWED' } as const;
				}
				yield* Effect.promise(() =>
					revokeSessionBatch(ctx, {
						userId,
						createdAtOrBefore: Date.now(),
						keepToken: session.token
					})
				);
				return { ok: true } as const;
			})
		)
	]),
	Layer.provide(RequireUserImpl),
	GroupImpl.finalize
);
