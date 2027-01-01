import { FunctionSpec, GroupSpec } from '@confect/core';
import * as Schema from 'effect/Schema';
import {
	ReplyChargeArgsSchema,
	ReplyFailureArgsSchema,
	ReplyRefundArgsSchema,
	ReplyWatchArgsSchema
} from './schemas';

export default GroupSpec.make()
	.addFunction(
		FunctionSpec.internalMutation({
			name: 'check',
			args: () => ReplyWatchArgsSchema.fields,
			returns: () => Schema.Null
		})
	)
	.addFunction(
		FunctionSpec.internalMutation({
			name: 'recordCharge',
			args: () => ReplyChargeArgsSchema.fields,
			returns: () => Schema.Null
		})
	)
	.addFunction(
		FunctionSpec.internalAction({
			name: 'refund',
			args: () => ReplyRefundArgsSchema.fields,
			returns: () => Schema.Null
		})
	)
	.addFunction(
		FunctionSpec.internalMutation({
			name: 'tellFailure',
			args: () => ReplyFailureArgsSchema.fields,
			returns: () => Schema.Null
		})
	);
