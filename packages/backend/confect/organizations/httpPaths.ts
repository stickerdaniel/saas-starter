/**
 * Every HTTP path of the configured organization plugin, disabled at the router.
 * Organization calls run in-process through `auth.api.*`, which `disabledPaths`
 * does not affect. `httpPaths.test.ts` fails while a plugin path is missing here.
 */
export const DISABLED_ORGANIZATION_PATHS = [
	'/organization/create',
	'/organization/update',
	'/organization/delete',
	'/organization/set-active',
	'/organization/get-organization',
	'/organization/get-full-organization',
	'/organization/list',
	'/organization/invite-member',
	'/organization/cancel-invitation',
	'/organization/accept-invitation',
	'/organization/get-invitation',
	'/organization/reject-invitation',
	'/organization/list-invitations',
	'/organization/get-active-member',
	'/organization/check-slug',
	'/organization/remove-member',
	'/organization/update-member-role',
	'/organization/leave',
	'/organization/list-user-invitations',
	'/organization/list-members',
	'/organization/get-active-member-role',
	'/organization/has-permission'
] as const;
