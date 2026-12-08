import type { GenericCtx } from '@convex-dev/better-auth';
import { FunctionImpl, GroupImpl } from '@confect/server';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { components } from '../convex/_generated/api';
import type { DataModel } from '../convex/_generated/dataModel';
import type { QueryCtx as ConvexQueryCtx } from '../convex/_generated/server';
import { Unauthenticated } from '../shared/effect/errors';
import databaseSchema from './_generated/schema';
import { MutationCtx, QueryCtx } from './_generated/services';
import RequireUserImpl from './middleware/RequireUser.impl';
import { CurrentUser } from './middleware/RequireUser.spec';
import type { TourId } from './schemas/productTours';
import tours from './tours.spec';

const sessionImpersonated = async (ctx: GenericCtx<DataModel>) => {
	const sessionId = (await ctx.auth.getUserIdentity())?.sessionId;
	if (typeof sessionId !== 'string') return true;
	const session = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
		model: 'session',
		where: [{ field: '_id', operator: 'eq', value: sessionId }],
		select: ['impersonatedBy']
	})) as { impersonatedBy?: string | null } | null;
	return session === null || Boolean(session.impersonatedBy);
};

const tourOwner = (ctx: GenericCtx<DataModel>, expectedUserId: string) =>
	Effect.gen(function* () {
		const { _id: userId } = yield* CurrentUser;
		if (userId !== expectedUserId || (yield* Effect.promise(() => sessionImpersonated(ctx)))) {
			return yield* Effect.fail(new Unauthenticated());
		}
		return userId;
	});

const tourRow = (ctx: Pick<ConvexQueryCtx, 'db'>, userId: string, tourId: TourId) =>
	Effect.promise(() =>
		ctx.db
			.query('productTours')
			.withIndex('by_userId_and_tourId', (q) => q.eq('userId', userId).eq('tourId', tourId))
			.unique()
	);

export default GroupImpl.make(databaseSchema, tours).pipe(
	Layer.provide([
		FunctionImpl.make(databaseSchema, tours, 'status', ({ tourId, expectedUserId }) =>
			Effect.gen(function* () {
				const ctx = yield* QueryCtx;
				const userId = yield* tourOwner(ctx, expectedUserId);
				const row = yield* tourRow(ctx, userId, tourId);
				if (row?.outcome) return row.outcome;
				return row?.step === undefined ? null : { step: row.step };
			})
		),
		FunctionImpl.make(databaseSchema, tours, 'progress', ({ tourId, step, expectedUserId }) =>
			Effect.gen(function* () {
				const ctx = yield* MutationCtx;
				const userId = yield* tourOwner(ctx, expectedUserId);
				const row = yield* tourRow(ctx, userId, tourId);
				if (row?.outcome) return null;
				if (row) {
					yield* Effect.promise(() => ctx.db.patch('productTours', row._id, { step }));
				} else {
					yield* Effect.promise(() => ctx.db.insert('productTours', { userId, tourId, step }));
				}
				return null;
			})
		),
		FunctionImpl.make(databaseSchema, tours, 'finish', ({ tourId, outcome, expectedUserId }) =>
			Effect.gen(function* () {
				const ctx = yield* MutationCtx;
				const userId = yield* tourOwner(ctx, expectedUserId);
				const row = yield* tourRow(ctx, userId, tourId);
				if (row) {
					yield* Effect.promise(() =>
						ctx.db.patch('productTours', row._id, { outcome, step: undefined })
					);
				} else {
					yield* Effect.promise(() => ctx.db.insert('productTours', { userId, tourId, outcome }));
				}
				return null;
			})
		)
	]),
	Layer.provide(RequireUserImpl),
	GroupImpl.finalize
);
