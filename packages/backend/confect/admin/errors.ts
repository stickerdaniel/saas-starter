import { ConvexError } from 'convex/values';

export const ADMIN_ERROR_CODES = {
	accessRequired: 'ADMIN_ACCESS_REQUIRED',
	cannotChangeOwnRole: 'ADMIN_CANNOT_CHANGE_OWN_ROLE',
	userNotFound: 'ADMIN_USER_NOT_FOUND',
	lastAdmin: 'ADMIN_LAST_ADMIN',
	accountNotClosed: 'ADMIN_ACCOUNT_NOT_CLOSED',
	accountAlreadyClosed: 'ADMIN_ACCOUNT_ALREADY_CLOSED',
	cannotCloseOwnAccount: 'ADMIN_CANNOT_CLOSE_OWN_ACCOUNT',
	impersonationNotAllowed: 'ADMIN_IMPERSONATION_NOT_ALLOWED',
	organizationOwnerRequired: 'ADMIN_ORGANIZATION_OWNER_REQUIRED',
	seedAdminExists: 'ADMIN_ALREADY_EXISTS'
} as const;

export type AdminErrorCode = (typeof ADMIN_ERROR_CODES)[keyof typeof ADMIN_ERROR_CODES];

export function createAdminError(
	code: AdminErrorCode,
	data: Record<string, string | number | boolean | null> = {}
) {
	return new ConvexError({ code, ...data });
}
