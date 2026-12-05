import { FunctionSpec, GroupSpec } from '@confect/core';
import * as Schema from 'effect/Schema';
import { AdminAccessRequiredCodec, AdminRefusalCodec, UnauthenticatedCodec } from '../errorCodecs';
import RequireAdmin from '../middleware/RequireAdmin.spec';

const Admitted = Schema.Struct({ ok: Schema.Literal(true) });

export default GroupSpec.make()
	.addFunction(
		FunctionSpec.internalMutation({
			name: 'admit',
			args: () => ({ userId: Schema.String }),
			returns: () =>
				Schema.Union([
					Admitted,
					Schema.Struct({ ok: Schema.Literal(false), code: Schema.Literal('RATE_LIMITED') })
				]),
			error: () => AdminRefusalCodec
		}).middleware(RequireAdmin)
	)
	.addFunction(
		FunctionSpec.publicAction({
			name: 'closeAccount',
			args: () => ({ userId: Schema.String }),
			returns: () =>
				Schema.Union([
					Schema.Struct({ success: Schema.Literal(true) }),
					Schema.Struct({
						success: Schema.Literal(false),
						code: Schema.Literals(['RATE_LIMITED', 'ACTIVE_SUBSCRIPTION', 'BILLING_UNAVAILABLE'])
					})
				]),
			error: () => Schema.Union([AdminRefusalCodec, AdminAccessRequiredCodec, UnauthenticatedCodec])
		})
	)
	.addFunction(
		FunctionSpec.internalMutation({
			name: 'commit',
			args: () => ({ userId: Schema.String }),
			returns: () => Admitted,
			error: () => AdminRefusalCodec
		}).middleware(RequireAdmin)
	)
	.addFunction(
		FunctionSpec.internalMutation({
			name: 'continueCleanup',
			args: () => ({ userId: Schema.String }),
			returns: () => Schema.Null
		})
	);
