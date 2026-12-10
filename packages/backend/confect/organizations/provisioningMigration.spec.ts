import { FunctionSpec, GroupSpec } from '@confect/core';
import * as Schema from 'effect/Schema';
import { Id } from '../_generated/id';

const Progress = Schema.Struct({
	version: Schema.Literal(1),
	status: Schema.Literals(['running', 'complete']),
	processed: Schema.Number
});

export default GroupSpec.make()
	.addFunction(
		FunctionSpec.internalMutation({
			name: 'runPage',
			args: () => ({
				id: Id('organizationProvisioningMigration'),
				cursor: Schema.NullOr(Schema.String)
			}),
			returns: () => Schema.Null
		})
	)
	.addFunction(
		FunctionSpec.internalMutation({
			name: 'start',
			args: () => ({}),
			returns: () => Progress
		})
	)
	.addFunction(
		FunctionSpec.internalQuery({
			name: 'status',
			args: () => ({}),
			returns: () => Schema.NullOr(Progress)
		})
	);
