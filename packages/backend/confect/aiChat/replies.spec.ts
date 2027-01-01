import { FunctionSpec, GroupSpec } from '@confect/core';
import * as Schema from 'effect/Schema';
import { ReplyRefundArgsSchema, ReplyTurnSchema, ReplyWatchArgsSchema } from './schemas';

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
			args: () => ReplyTurnSchema.fields,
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
			args: () => ReplyTurnSchema.fields,
			returns: () => Schema.Null
		})
	);
