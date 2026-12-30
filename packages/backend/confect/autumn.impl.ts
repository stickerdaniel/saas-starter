import { FunctionImpl, GroupImpl } from './_generated/server';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { ActionCtx } from './_generated/services';
import { readCustomer } from './autumn';
import {
	attachPurchase,
	checkoutPurchase,
	openBillingPortal,
	purchaseCatalog
} from './autumnPurchase';
import autumn from './autumn.spec';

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
		FunctionImpl.make(autumn, 'createCustomer', (args) =>
			Effect.gen(function* () {
				const ctx = yield* ActionCtx;
				return yield* Effect.promise(() => readCustomer(ctx, args));
			})
		)
	]),
	GroupImpl.finalize
);
