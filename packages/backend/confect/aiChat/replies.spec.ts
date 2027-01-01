import { FunctionSpec, GroupSpec } from '@confect/core';
import * as Schema from 'effect/Schema';
import {
	ReplyFailureArgsSchema,
	ReplyRefSchema,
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
		FunctionSpec.internalQuery({
			name: 'isOpen',
			args: () => ReplyRefSchema.fields,
			returns: () => Schema.Boolean
		})
	)
	.addFunction(
		FunctionSpec.internalMutation({
			name: 'recordCharge',
			args: () => ReplyRefSchema.fields,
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
