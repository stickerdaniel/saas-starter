import type { OrganizationRefusalCode } from '@repo/backend/confect/errorCodecs.ts';
import { getConvexErrorData } from '#lib/utils/convex-errors.js';

const ROLE = 'settings.organization.errors.role';
const OWNER = 'settings.organization.errors.owner_required';
const FAILED = 'settings.organization.errors.failed';
const GONE = 'settings.organization.errors.not_member';

const REFUSAL_KEYS = {
	ORGANIZATIONS_DISABLED: 'settings.organization.errors.disabled',
	IMPERSONATION_NOT_ALLOWED: 'settings.organization.errors.impersonation',
	ORGANIZATION_ROLE_REQUIRED: ROLE,
	ORGANIZATION_MEMBERSHIP_REQUIRED: GONE,
	OPEN_OWNER_REQUIRED: OWNER,
	ORGANIZATION_ACTION_FAILED: FAILED,
	USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION: GONE,
	YOU_ARE_NOT_ALLOWED_TO_CREATE_A_NEW_ORGANIZATION: ROLE,
	YOU_HAVE_REACHED_THE_MAXIMUM_NUMBER_OF_ORGANIZATIONS: FAILED,
	ORGANIZATION_ALREADY_EXISTS: FAILED,
	ORGANIZATION_SLUG_ALREADY_TAKEN: FAILED,
	ORGANIZATION_NOT_FOUND: 'settings.organization.errors.organization_not_found',
	MEMBER_NOT_FOUND: 'settings.organization.errors.member_not_found',
	ROLE_NOT_FOUND: ROLE,
	YOU_ARE_NOT_ALLOWED_TO_UPDATE_THIS_ORGANIZATION: ROLE,
	YOU_ARE_NOT_ALLOWED_TO_DELETE_THIS_ORGANIZATION: ROLE,
	YOU_ARE_NOT_ALLOWED_TO_DELETE_THIS_MEMBER: ROLE,
	YOU_ARE_NOT_ALLOWED_TO_UPDATE_THIS_MEMBER: ROLE,
	YOU_CANNOT_LEAVE_THE_ORGANIZATION_AS_THE_ONLY_OWNER: OWNER,
	YOU_CANNOT_LEAVE_THE_ORGANIZATION_WITHOUT_AN_OWNER: OWNER,
	YOU_ARE_NOT_ALLOWED_TO_INVITE_USERS_TO_THIS_ORGANIZATION: ROLE,
	YOU_ARE_NOT_ALLOWED_TO_INVITE_USER_WITH_THIS_ROLE: ROLE,
	USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION: 'settings.organization.errors.already_member',
	USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION: 'settings.organization.errors.already_invited',
	INVITATION_LIMIT_REACHED: 'settings.organization.errors.invitation_limit',
	INVITATION_NOT_FOUND: 'settings.organization.errors.invitation_not_found',
	YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION: 'settings.organization.errors.wrong_recipient',
	EMAIL_VERIFICATION_REQUIRED_BEFORE_ACCEPTING_OR_REJECTING_INVITATION:
		'settings.organization.errors.verify_email',
	YOU_ARE_NOT_ALLOWED_TO_CANCEL_THIS_INVITATION: ROLE,
	ORGANIZATION_MEMBERSHIP_LIMIT_REACHED: 'settings.organization.errors.membership_limit'
} as const satisfies Record<OrganizationRefusalCode, string>;

type RefusalKey = (typeof REFUSAL_KEYS)[OrganizationRefusalCode];

export type RefusalMessage =
	| { key: RefusalKey }
	| { key: 'settings.organization.errors.rate_limited'; params: { minutes: number } }
	| { key: 'settings.organization.errors.network' };

const isRefusalCode = (code: unknown): code is OrganizationRefusalCode =>
	typeof code === 'string' && Object.hasOwn(REFUSAL_KEYS, code);

export function refusalMessage(error: unknown): RefusalMessage {
	const data = getConvexErrorData(error);
	if (!data) return { key: 'settings.organization.errors.network' };
	if (data.code === 'RATE_LIMITED') {
		const retryAfter = typeof data.retryAfter === 'number' ? data.retryAfter : 60_000;
		return {
			key: 'settings.organization.errors.rate_limited',
			params: { minutes: Math.max(1, Math.ceil(retryAfter / 60_000)) }
		};
	}
	return { key: isRefusalCode(data.code) ? REFUSAL_KEYS[data.code] : FAILED };
}

export const refusalCode = (error: unknown) => {
	const code = getConvexErrorData(error)?.code;
	return isRefusalCode(code) ? code : undefined;
};

type Translate = (key: string, params?: Record<string, string | number>) => string;

export const refusalText = (translate: Translate, error: unknown) => {
	const message = refusalMessage(error);
	return 'params' in message ? translate(message.key, message.params) : translate(message.key);
};
