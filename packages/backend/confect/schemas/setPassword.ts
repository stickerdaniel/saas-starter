import * as Schema from 'effect/Schema';

export const NewPassword = Schema.Struct({ newPassword: Schema.String });

export const SetPasswordResult = Schema.Struct({
	ok: Schema.Boolean,
	code: Schema.optional(Schema.String),
	retryAfter: Schema.optional(Schema.Number)
});
