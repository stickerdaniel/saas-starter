import { FunctionSpec, GroupSpec } from '@confect/core';
import * as Schema from 'effect/Schema';

const PurchaseArgs = () => ({
	productId: Schema.String,
	successUrl: Schema.optional(Schema.String),
	options: Schema.optional(
		Schema.Array(Schema.Struct({ featureId: Schema.String, quantity: Schema.Number }))
	)
});

const answerStatus = () => ({
	error: Schema.NullOr(Schema.Struct({ message: Schema.String, code: Schema.String })),
	statusCode: Schema.optional(Schema.Number)
});

const AutumnResult = () => Schema.Struct({ data: Schema.Unknown, ...answerStatus() });

const BrowserCustomer = () =>
	Schema.Struct({
		products: Schema.Array(Schema.Struct({ id: Schema.String, status: Schema.String })),
		features: Schema.Record(
			Schema.String,
			Schema.Struct({
				balance: Schema.optional(Schema.NullOr(Schema.Number)),
				usage: Schema.optional(Schema.Number),
				included_usage: Schema.optional(Schema.Union([Schema.Number, Schema.Literal('inf')]))
			})
		)
	});

const CustomerResult = () =>
	Schema.Struct({ data: Schema.NullOr(BrowserCustomer()), ...answerStatus() });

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
	.addFunction(
		FunctionSpec.publicAction({
			name: 'createCustomer',
			args: () => ({ errorOnNotFound: Schema.optional(Schema.Boolean) }),
			returns: CustomerResult
		})
	);
