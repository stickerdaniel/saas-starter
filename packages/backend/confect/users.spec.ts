import { FunctionSpec, GroupSpec } from '@confect/core';
import * as Schema from 'effect/Schema';
import { UnauthenticatedCodec } from './errorCodecs';
import RequireUser from './middleware/RequireUser.spec';
import { BetterAuthUserId, BetterAuthUserSchema } from './schemas/betterAuth';
import { NewPassword, SetPasswordResult } from './schemas/setPassword';

const { pendingVisitorId: _pendingVisitorId, ...viewerFields } = BetterAuthUserSchema.fields;

const Viewer = Schema.Struct({
	_id: BetterAuthUserId,
	_creationTime: Schema.Number,
	...viewerFields
});

export default GroupSpec.make()
	.addFunction(
		FunctionSpec.publicMutation({
			name: 'dismissPasskeyNudge',
			args: () => ({}),
			returns: () => Schema.Null
		}).middleware(RequireUser)
	)
	.addFunction(
		FunctionSpec.publicQuery({
			name: 'getPasskeyNudgeDismissal',
			args: () => ({}),
			returns: () => Schema.Number
		}).middleware(RequireUser)
	)
	.addFunction(
		FunctionSpec.publicQuery({
			name: 'hasPassword',
			args: () => ({}),
			returns: () => Schema.Boolean
		}).middleware(RequireUser)
	)
	.addFunction(
		FunctionSpec.publicMutation({
			name: 'setPassword',
			args: () => NewPassword.fields,
			returns: () => SetPasswordResult
		}).middleware(RequireUser)
	)
	.addFunction(
		FunctionSpec.publicQuery({
			name: 'viewer',
			args: () => ({}),
			returns: () => Viewer
		}).middleware(RequireUser)
	)
	.addFunction(
		FunctionSpec.internalQuery({
			name: 'viewerAs',
			args: () => ({ userId: Schema.String }),
			returns: () => Viewer,
			error: () => UnauthenticatedCodec
		})
	);
