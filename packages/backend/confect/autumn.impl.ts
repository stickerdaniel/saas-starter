import { FunctionImpl, GroupImpl } from './_generated/server';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { components } from '../convex/_generated/api';
import refs from './_generated/refs';
import { ActionCtx, Scheduler } from './_generated/services';
import { createCustomer, updateCustomerEmail } from './autumn';
import {
	attachPurchase,
	checkoutPurchase,
	openBillingPortal,
	purchaseCatalog
} from './autumnPurchase';
import autumn from './autumn.spec';

const EMAIL_RETRY_DELAYS = ['1 minute', '10 minutes', '1 hour', '6 hours', '24 hours'] as const;

export default GroupImpl.make(autumn).pipe(
	Layer.provide([
		FunctionImpl.make(autumn, 'attach', (args) =>
			Effect.gen(function* () {
				const ctx = yield* ActionCtx;
				return yield* Effect.promise(() => attachPurchase(ctx, args, purchaseCatalog));
			})
		),
		FunctionImpl.make(autumn, 'billingPortal', (args) =>
			Effect.gen(function* () {
				const ctx = yield* ActionCtx;
				return yield* Effect.promise(() => openBillingPortal(ctx, args));
			})
		),
		FunctionImpl.make(autumn, 'checkout', (args) =>
			Effect.gen(function* () {
				const ctx = yield* ActionCtx;
				return yield* Effect.promise(() => checkoutPurchase(ctx, args, purchaseCatalog));
			})
		),
		FunctionImpl.make(autumn, 'createCustomer', createCustomer),
		FunctionImpl.make(autumn, 'syncCustomerEmail', ({ userId, attempt }) =>
			Effect.gen(function* () {
				const ctx = yield* ActionCtx;
				const user = (yield* Effect.promise(() =>
					ctx.runQuery(components.betterAuth.adapter.findOne, {
						model: 'user',
						where: [{ field: '_id', operator: 'eq', value: userId }],
						select: ['email']
					})
				)) as { email: string } | null;
				if (!user) return null;

				const outcome = yield* Effect.promise(() => updateCustomerEmail(userId, user.email));
				const delay = EMAIL_RETRY_DELAYS[attempt];
				if (outcome !== 'retry' || !delay) return null;
				yield* (yield* Scheduler).runAfter(
					Duration.fromInputUnsafe(delay),
					refs.internal.autumn.syncCustomerEmail,
					{ userId, attempt: attempt + 1 }
				);
				return null;
			})
		)
	]),
	GroupImpl.finalize
);
