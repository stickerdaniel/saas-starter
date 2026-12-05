import { FunctionSpec, GroupSpec } from '@confect/core';
import * as Schema from 'effect/Schema';

export default GroupSpec.make().addFunction(
	FunctionSpec.internalMutation({
		name: 'deleteStaleVisitors',
		args: () => ({}),
		returns: () => Schema.Struct({ deleted: Schema.Number, kept: Schema.Number })
	})
);
