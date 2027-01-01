import { FunctionSpec, GroupSpec } from '@confect/core';
import * as Schema from 'effect/Schema';
import type { createCustomer } from './autumn';

const PurchaseArgs = () => ({
	productId: Schema.String,
	successUrl: Schema.optional(Schema.String),
	options: Schema.optional(
		Schema.Array(Schema.Struct({ featureId: Schema.String, quantity: Schema.Number }))
	)
});

const AutumnResult = () =>
	Schema.Struct({
		data: Schema.Unknown,
		error: Schema.NullOr(Schema.Struct({ message: Schema.String, code: Schema.String })),
		statusCode: Schema.optional(Schema.Number)
	});

export default GroupSpec.make()
	.addFunction(
		FunctionSpec.publicAction({ name: 'attach', args: PurchaseArgs, returns: AutumnResult })
	)
	.addFunction(
		FunctionSpec.publicAction({
			name: 'billingPortal',
			args: () => ({ returnUrl: Schema.optional(Schema.String) }),
			returns: AutumnResult
		})
	)
	.addFunction(
		FunctionSpec.publicAction({ name: 'checkout', args: PurchaseArgs, returns: AutumnResult })
	)
	.addFunction(FunctionSpec.convexPublicAction<typeof createCustomer>()('createCustomer'))
	.addFunction(
		FunctionSpec.internalAction({
			name: 'syncCustomerEmail',
			args: () => ({ userId: Schema.String, attempt: Schema.Number }),
			returns: () => Schema.Null
		})
	);
