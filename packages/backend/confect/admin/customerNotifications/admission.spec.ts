import { FunctionSpec, GroupSpec } from '@confect/core';
import * as Schema from 'effect/Schema';
import { CurrentSchema, PaidPeriodSchema, PaymentSchema } from './billing';
import { PeriodTimesSchema, ReadTriggerSchema } from './due';

export default GroupSpec.make()
	.addFunction(
		FunctionSpec.internalMutation({
			name: 'admitHistory',
			args: () => ({
				userId: Schema.String,
				periods: Schema.Array(PaidPeriodSchema),
				chargesUnread: Schema.Boolean,
				trigger: ReadTriggerSchema,
				observedAt: Schema.Number
			}),
			returns: () => Schema.Struct({ waiting: Schema.Boolean })
		})
	)
	.addFunction(
		FunctionSpec.internalMutation({
			name: 'admitObservation',
			args: () => ({
				userId: Schema.String,
				/** Sent by requests that started before a deploy of this version, and ignored. */
				firstPayment: Schema.optional(Schema.NullOr(PaymentSchema)),
				current: Schema.NullOr(CurrentSchema),
				observedAt: Schema.Number
			}),
			returns: () => Schema.Null
		})
	)
	.addFunction(
		FunctionSpec.internalQuery({
			name: 'customersWithNews',
			args: () => ({
				customers: Schema.Array(
					Schema.Struct({ userId: Schema.String, periods: Schema.Array(PeriodTimesSchema) })
				),
				trigger: ReadTriggerSchema,
				observedAt: Schema.Number
			}),
			returns: () => Schema.Array(Schema.String)
		})
	);
