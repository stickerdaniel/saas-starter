import { APIError } from 'better-auth/api';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import { convexErrorData } from '../utils/convexErrorData';

const GrantRejection = Schema.Struct({
	code: Schema.Literals([
		'oauth_consent_user_missing',
		'oauth_consent_stale_reference',
		'oauth_refresh_without_grant'
	])
});

export type GrantRejectionCode = (typeof GrantRejection.Type)['code'];

const OAUTH_ERRORS = {
	oauth_consent_user_missing: { error: 'invalid_request', error_description: 'user not found' },
	oauth_consent_stale_reference: {
		error: 'invalid_request',
		error_description: 'grant revoked during consent'
	},
	oauth_refresh_without_grant: { error: 'invalid_grant', error_description: 'grant revoked' }
} satisfies Record<GrantRejectionCode, { error: string; error_description: string }>;

const decodeGrantRejection = Schema.decodeUnknownOption(GrantRejection);

export const asOAuthError = (error: unknown): never => {
	const rejection = decodeGrantRejection(convexErrorData(error));
	if (Option.isSome(rejection)) {
		throw new APIError('BAD_REQUEST', OAUTH_ERRORS[rejection.value.code]);
	}
	throw error;
};
