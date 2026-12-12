import { FunctionImpl, GroupImpl } from '@confect/server';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { components } from '../../convex/_generated/api';
import refs from '../_generated/refs';
import databaseSchema from '../_generated/schema';
import { MutationCtx, MutationRunner } from '../_generated/services';
import { readCustomerBilling } from '../admin/customerNotifications/autumnRead';
import { ADMIN_ERROR_CODES } from '../admin/errors';
import type { BetterAuthUser } from '../admin/types';
import { getCapabilityConfigurations } from '../env';
import { AdminRefusal } from '../errorCodecs';
import RequireAdminImpl from '../middleware/RequireAdmin.impl';
import { CurrentUser } from '../middleware/RequireUser.spec';
import { isSoleOpenOwner } from '../organizations/access';
import { appRateLimiter } from '../rateLimit';
import { isVisitor } from '../utils/visitor';
import { callerSession, commitClosure, continueCleanup } from './closure';
import { classifyForClosure } from './closureBilling';
import { accountClosureHooks } from './closureHooks';
import { isClosed } from './lifecycle';
import closure from './closure.spec';

const billingPreflight = (userId: string) =>
	Effect.gen(function* () {
		const billing = getCapabilityConfigurations().billing;
		if (billing.state === 'disabled') return 'clear' as const;
		if (billing.state === 'misconfigured') return 'BILLING_UNAVAILABLE' as const;
		return classifyForClosure(yield* readCustomerBilling(userId), Date.now());
	});

const refuse = (code: AdminRefusal['code']) => Effect.fail(new AdminRefusal({ code }));

/**
 * The checks both closing mutations run against their own transaction: the
 * caller is no impersonation session, the target is another account, the
 * target exists, is no visitor and is open, and no organization with other
 * members is left without an open owner. Succeeds with the target.
 */
const closingAdmission = (actor: { _id: string }, userId: string) =>
	Effect.gen(function* () {
		const ctx = yield* MutationCtx;
		const session = yield* Effect.promise(() => callerSession(ctx));
		if (session?.impersonatedBy) return yield* refuse(ADMIN_ERROR_CODES.impersonationNotAllowed);
		if (actor._id === userId) return yield* refuse(ADMIN_ERROR_CODES.cannotCloseOwnAccount);
		const target = (yield* Effect.promise(() =>
			ctx.runQuery(components.betterAuth.adapter.findOne, {
				model: 'user',
				where: [{ field: '_id', operator: 'eq', value: userId }]
			})
		)) as BetterAuthUser | null;
		if (!target || isVisitor(target)) return yield* refuse(ADMIN_ERROR_CODES.userNotFound);
		if (isClosed(target)) return yield* refuse(ADMIN_ERROR_CODES.accountAlreadyClosed);
		if (yield* isSoleOpenOwner(ctx, userId)) {
			return yield* refuse(ADMIN_ERROR_CODES.organizationOwnerRequired);
		}
		return target;
	});

export default GroupImpl.make(databaseSchema, closure).pipe(
	Layer.provide([
		FunctionImpl.make(databaseSchema, closure, 'admit', ({ userId }) =>
			Effect.gen(function* () {
				const actor = yield* CurrentUser;
				yield* closingAdmission(actor, userId);
				const ctx = yield* MutationCtx;
				const limit = yield* Effect.promise(() =>
					appRateLimiter.limit(ctx, 'closeAccount', { key: actor._id })
				);
				return limit.ok ? ({ ok: true } as const) : ({ ok: false, code: 'RATE_LIMITED' } as const);
			})
		),
		FunctionImpl.make(databaseSchema, closure, 'closeAccount', ({ userId }) =>
			Effect.gen(function* () {
				const mutations = yield* MutationRunner;
				const admitted = yield* mutations
					.runMutation(refs.internal.account.closure.admit, { userId })
					.pipe(Effect.catchTag('SchemaError', Effect.die));
				if (!admitted.ok) return { success: false, code: admitted.code } as const;
				const billing = yield* billingPreflight(userId);
				if (billing !== 'clear') return { success: false, code: billing } as const;
				yield* mutations
					.runMutation(refs.internal.account.closure.commit, { userId })
					.pipe(Effect.catchTag('SchemaError', Effect.die));
				return { success: true } as const;
			})
		),
		FunctionImpl.make(databaseSchema, closure, 'commit', ({ userId }) =>
			Effect.gen(function* () {
				const actor = yield* CurrentUser;
				const target = yield* closingAdmission(actor, userId);
				const ctx = yield* MutationCtx;
				const closedAt = yield* Effect.promise(() =>
					commitClosure(ctx, target, accountClosureHooks)
				);
				yield* Effect.promise(() =>
					ctx.db.insert('adminAuditLogs', {
						adminUserId: actor._id,
						action: 'close_account',
						targetUserId: userId,
						metadata: { closedAt },
						timestamp: closedAt
					})
				);
				return { ok: true } as const;
			})
		),
		FunctionImpl.make(databaseSchema, closure, 'continueCleanup', ({ userId }) =>
			Effect.gen(function* () {
				const ctx = yield* MutationCtx;
				yield* Effect.promise(() => continueCleanup(ctx, userId));
				return null;
			})
		)
	]),
	Layer.provide(RequireAdminImpl),
	GroupImpl.finalize
);
