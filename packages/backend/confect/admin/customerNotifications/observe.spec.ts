import { FunctionSpec, GroupSpec } from '@confect/core';
import * as Schema from 'effect/Schema';
import { ReadTriggerSchema } from './due';

export default GroupSpec.make()
	.addFunction(
		FunctionSpec.internalAction({
			name: 'observeCustomer',
			args: () => ({
				userId: Schema.String,
				trigger: ReadTriggerSchema,
				attempt: Schema.Number
			}),
			returns: () => Schema.Null
		})
	)
	.addFunction(
		FunctionSpec.internalAction({
			name: 'observeDaily',
			args: () => ({ attempt: Schema.Number }),
			returns: () => Schema.Null
		})
	);
