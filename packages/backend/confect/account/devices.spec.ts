import { FunctionSpec, GroupSpec } from '@confect/core';
import * as Schema from 'effect/Schema';
import RequireUser from '../middleware/RequireUser.spec';

const Device = Schema.Struct({
	sessionId: Schema.String,
	userAgent: Schema.NullOr(Schema.String),
	/** Better Auth renews a session once its last renewal is a day old, so this can lag a day. */
	lastUsedAt: Schema.Number,
	isCurrent: Schema.Boolean
});

const SignOutResult = Schema.Union([
	Schema.Struct({ ok: Schema.Literal(true) }),
	Schema.Struct({
		ok: Schema.Literal(false),
		code: Schema.Literal('IMPERSONATION_NOT_ALLOWED')
	})
]);

export default GroupSpec.make()
	.addFunction(
		FunctionSpec.publicQuery({
			name: 'list',
			args: () => ({}),
			returns: () => Schema.Array(Device)
		}).middleware(RequireUser)
	)
	.addFunction(
		FunctionSpec.publicMutation({
			name: 'signOut',
			args: () => ({ sessionId: Schema.String }),
			returns: () => SignOutResult
		}).middleware(RequireUser)
	)
	.addFunction(
		FunctionSpec.publicMutation({
			name: 'signOutOthers',
			args: () => ({}),
			returns: () => SignOutResult
		}).middleware(RequireUser)
	);
