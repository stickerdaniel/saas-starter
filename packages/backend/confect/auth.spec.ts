import { FunctionSpec, GroupSpec } from '@confect/core';
import * as Schema from 'effect/Schema';
import type { onCreate, onDelete, onUpdate } from './authServer';

export default GroupSpec.make()
	.addFunction(
		FunctionSpec.publicQuery({
			name: 'getAvailableOAuthProviders',
			args: () => ({}),
			returns: () => Schema.Struct({ google: Schema.Boolean, github: Schema.Boolean })
		})
	)
	.addFunction(
		FunctionSpec.internalAction({
			name: 'issuePasswordReset',
			args: () => ({ email: Schema.String, redirectTo: Schema.optional(Schema.String) }),
			returns: () => Schema.Null
		})
	)
	.addFunction(
		FunctionSpec.internalMutation({
			name: 'completePasswordReset',
			args: () => ({ identifier: Schema.String, passwordHash: Schema.String }),
			returns: () => Schema.NullOr(Schema.Literals(['INVALID_TOKEN', 'USER_NOT_FOUND']))
		})
	)
	.addFunction(
		FunctionSpec.internalMutation({
			name: 'commitPasswordChange',
			args: () => ({
				sessionToken: Schema.String,
				verifiedHash: Schema.String,
				passwordHash: Schema.String,
				rotateSession: Schema.NullOr(
					Schema.Struct({ ipAddress: Schema.String, userAgent: Schema.String })
				)
			}),
			returns: () =>
				Schema.Union([
					Schema.Struct({ rejection: Schema.Literals(['UNAUTHORIZED', 'INVALID_PASSWORD']) }),
					Schema.Struct({ token: Schema.NullOr(Schema.String) })
				])
		})
	)
	.addFunction(
		FunctionSpec.internalMutation({
			name: 'requestEmailChange',
			args: () => ({
				sessionToken: Schema.String,
				newEmail: Schema.String,
				locale: Schema.String
			}),
			returns: () => Schema.NullOr(Schema.Literal('EMAIL_CHANGE_NOT_ALLOWED'))
		})
	)
	.addFunction(
		FunctionSpec.internalMutation({
			name: 'commitEmailChange',
			args: () => ({ token: Schema.String, callerId: Schema.NullOr(Schema.String) }),
			returns: () =>
				Schema.Union([
					Schema.Struct({
						rejection: Schema.Literals(['INVALID_TOKEN', 'OTHER_ACCOUNT', 'USER_ALREADY_EXISTS'])
					}),
					Schema.Struct({ step: Schema.Literals(['approval', 'confirmation']) })
				])
		})
	)
	.addFunction(
		FunctionSpec.internalMutation({
			name: 'revokeSessions',
			args: () => ({
				userId: Schema.String,
				createdAtOrBefore: Schema.Number,
				keepToken: Schema.optional(Schema.String)
			}),
			returns: () => Schema.Null
		})
	)
	.addFunction(
		FunctionSpec.internalMutation({
			name: 'revokeSessionTokens',
			args: () => ({
				model: Schema.Literals(['oauthAccessToken', 'oauthRefreshToken']),
				sessionIds: Schema.Array(Schema.String),
				cursor: Schema.NullOr(Schema.String)
			}),
			returns: () => Schema.Null
		})
	)
	.addFunction(FunctionSpec.convexInternalMutation<typeof onCreate>()('onCreate'))
	.addFunction(FunctionSpec.convexInternalMutation<typeof onDelete>()('onDelete'))
	.addFunction(FunctionSpec.convexInternalMutation<typeof onUpdate>()('onUpdate'));
