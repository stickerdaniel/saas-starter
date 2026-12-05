import { FunctionSpec, GroupSpec } from '@confect/core';
import * as Schema from 'effect/Schema';
import { UnauthenticatedCodec } from '../errorCodecs';
import RequireUser from '../middleware/RequireUser.spec';

const CloseRefusal = Schema.Literals([
	'IMPERSONATION_NOT_ALLOWED',
	'SESSION_NOT_FRESH',
	'RATE_LIMITED',
	'LAST_ADMIN'
]);

const Refused = Schema.Struct({ ok: Schema.Literal(false), code: CloseRefusal });

export default GroupSpec.make()
	.addFunction(
		FunctionSpec.internalMutation({
			name: 'admit',
			args: () => ({}),
			returns: () =>
				Schema.Union([Schema.Struct({ ok: Schema.Literal(true), userId: Schema.String }), Refused])
		}).middleware(RequireUser)
	)
	.addFunction(
		FunctionSpec.internalAction({
			name: 'close',
			args: () => ({}),
			returns: () =>
				Schema.Union([
					Schema.Struct({ ok: Schema.Literal(true) }),
					Refused,
					Schema.Struct({
						ok: Schema.Literal(false),
						code: Schema.Literals(['ACTIVE_SUBSCRIPTION', 'BILLING_UNAVAILABLE'])
					})
				]),
			error: () => UnauthenticatedCodec
		})
	)
	.addFunction(
		FunctionSpec.internalMutation({
			name: 'commit',
			args: () => ({}),
			returns: () => Schema.Union([Schema.Struct({ ok: Schema.Literal(true) }), Refused])
		}).middleware(RequireUser)
	)
	.addFunction(
		FunctionSpec.internalMutation({
			name: 'continueCleanup',
			args: () => ({ userId: Schema.String }),
			returns: () => Schema.Null
		})
	);
