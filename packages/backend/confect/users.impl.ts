import { FunctionImpl, GroupImpl } from './_generated/server';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import type { QueryCtx as ConvexQueryCtx } from '../convex/_generated/server';
import refs from './_generated/refs';
import { MutationCtx, MutationRunner, QueryCtx } from './_generated/services';
import { hasUsablePassword } from './credentialAccounts';
import RequireUserImpl, { actingUser } from './middleware/RequireUser.impl';
import { CurrentUser } from './middleware/RequireUser.spec';
import users from './users.spec';

const NUDGE_DEFERRAL = Duration.days(30);

const passkeyNudgeDismissal = (ctx: Pick<ConvexQueryCtx, 'db'>, userId: string) =>
	Effect.promise(() =>
		ctx.db
			.query('passkeyNudgeDismissals')
			.withIndex('by_userId', (q) => q.eq('userId', userId))
			.unique()
	);

export default GroupImpl.make(users).pipe(
	Layer.provide([
		FunctionImpl.make(users, 'dismissPasskeyNudge', () =>
			Effect.gen(function* () {
				const { _id: userId } = yield* CurrentUser;
				const ctx = yield* MutationCtx;
				const dismissal = yield* passkeyNudgeDismissal(ctx, userId);
				const deferredUntil = Date.now() + Duration.toMillis(NUDGE_DEFERRAL);
				if (dismissal) {
					yield* Effect.promise(() =>
						ctx.db.patch('passkeyNudgeDismissals', dismissal._id, { deferredUntil })
					);
				} else {
					yield* Effect.promise(() =>
						ctx.db.insert('passkeyNudgeDismissals', { userId, deferredUntil })
					);
				}
				return null;
			})
		),
		FunctionImpl.make(users, 'getPasskeyNudgeDismissal', () =>
			Effect.gen(function* () {
				const { _id: userId } = yield* CurrentUser;
				const dismissal = yield* passkeyNudgeDismissal(yield* QueryCtx, userId);
				return dismissal?.deferredUntil ?? 0;
			})
		),
		FunctionImpl.make(users, 'hasPassword', () =>
			Effect.gen(function* () {
				const { _id: userId } = yield* CurrentUser;
				const ctx = yield* QueryCtx;
				return yield* Effect.promise(() => hasUsablePassword(ctx, userId));
			})
		),
		FunctionImpl.make(users, 'setPassword', (args) =>
			Effect.gen(function* () {
				return yield* (yield* MutationRunner)
					.runMutation(refs.internal.password.setFirst, args)
					.pipe(Effect.orDie);
			})
		),
		FunctionImpl.make(users, 'viewer', () =>
			Effect.gen(function* () {
				return yield* CurrentUser;
			})
		),
		FunctionImpl.make(users, 'viewerAs', ({ userId }) =>
			Effect.gen(function* () {
				return yield* QueryCtx.use(actingUser(userId));
			})
		)
	]),
	Layer.provide(RequireUserImpl),
	GroupImpl.finalize
);
