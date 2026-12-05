import { FunctionImpl, GroupImpl } from '@confect/server';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import databaseSchema from './_generated/schema';
import { ActionCtx } from './_generated/services';
import { createCustomer } from './autumn';
import {
	attachPurchase,
	checkoutPurchase,
	openBillingPortal,
	purchaseCatalog
} from './autumnPurchase';
import autumn from './autumn.spec';

export default GroupImpl.make(databaseSchema, autumn).pipe(
	Layer.provide([
		FunctionImpl.make(databaseSchema, autumn, 'attach', (args) =>
			Effect.gen(function* () {
				const ctx = yield* ActionCtx;
				return yield* Effect.promise(() => attachPurchase(ctx, args, purchaseCatalog));
			})
		),
		FunctionImpl.make(databaseSchema, autumn, 'billingPortal', (args) =>
			Effect.gen(function* () {
				const ctx = yield* ActionCtx;
				return yield* Effect.promise(() => openBillingPortal(ctx, args));
			})
		),
		FunctionImpl.make(databaseSchema, autumn, 'checkout', (args) =>
			Effect.gen(function* () {
				const ctx = yield* ActionCtx;
				return yield* Effect.promise(() => checkoutPurchase(ctx, args, purchaseCatalog));
			})
		),
		FunctionImpl.make(databaseSchema, autumn, 'createCustomer', createCustomer)
	]),
	GroupImpl.finalize
);
