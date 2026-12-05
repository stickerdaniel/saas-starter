import { FunctionImpl, GroupImpl } from '@confect/server';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import refs from '../_generated/refs';
import databaseSchema from '../_generated/schema';
import { MutationCtx, MutationRunner } from '../_generated/services';
import { readCustomerBilling } from '../admin/customerNotifications/autumnRead';
import { getCapabilityConfigurations } from '../env';
import RequireUserImpl from '../middleware/RequireUser.impl';
import { CurrentUser } from '../middleware/RequireUser.spec';
import { closeRefusal, commitClosure, continueCleanup } from './closure';
import { classifyForClosure } from './closureBilling';
import { accountClosureHooks } from './closureHooks';
import closure from './closure.spec';

const billingPreflight = (userId: string) =>
	Effect.gen(function* () {
		const billing = getCapabilityConfigurations().billing;
		if (billing.state === 'disabled') return 'clear' as const;
		if (billing.state === 'misconfigured') return 'BILLING_UNAVAILABLE' as const;
		return classifyForClosure(yield* readCustomerBilling(userId), Date.now());
	});

export default GroupImpl.make(databaseSchema, closure).pipe(
	Layer.provide([
		FunctionImpl.make(databaseSchema, closure, 'admit', () =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const ctx = yield* MutationCtx;
				const code = yield* Effect.promise(() => closeRefusal(ctx, user, { rateLimit: true }));
				return code ? ({ ok: false, code } as const) : ({ ok: true, userId: user._id } as const);
			})
		),
		FunctionImpl.make(databaseSchema, closure, 'close', () =>
			Effect.gen(function* () {
				const mutations = yield* MutationRunner;
				const admitted = yield* mutations
					.runMutation(refs.internal.account.closure.admit, {})
					.pipe(Effect.catchTag('SchemaError', Effect.die));
				if (!admitted.ok) return admitted;
				const billing = yield* billingPreflight(admitted.userId);
				if (billing !== 'clear') return { ok: false, code: billing } as const;
				return yield* mutations
					.runMutation(refs.internal.account.closure.commit, {})
					.pipe(Effect.catchTag('SchemaError', Effect.die));
			})
		),
		FunctionImpl.make(databaseSchema, closure, 'commit', () =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const ctx = yield* MutationCtx;
				const code = yield* Effect.promise(() => closeRefusal(ctx, user, { rateLimit: false }));
				if (code) return { ok: false, code } as const;
				yield* Effect.promise(() => commitClosure(ctx, user, accountClosureHooks));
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
	Layer.provide(RequireUserImpl),
	GroupImpl.finalize
);
