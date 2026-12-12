import type { organization } from 'better-auth/plugins/organization';

type BetterAuthOrganizationCode = keyof ReturnType<typeof organization>['$ERROR_CODES'];

export type OrganizationErrorCode =
	| BetterAuthOrganizationCode
	| 'ORGANIZATIONS_DISABLED'
	| 'IMPERSONATION_NOT_ALLOWED'
	| 'ORGANIZATION_ROLE_REQUIRED'
	| 'ORGANIZATION_MEMBERSHIP_REQUIRED'
	| 'OPEN_OWNER_REQUIRED'
	| 'ORGANIZATION_ACTION_FAILED';
