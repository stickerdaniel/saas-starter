/** The Convex registration builders the local rules recognise by name. */

/** Convex's own builders from `_generated/server`. */
export const RAW_REGISTRARS = [
	'query',
	'mutation',
	'action',
	'internalQuery',
	'internalMutation',
	'internalAction'
];

export const GENERIC_REGISTRARS = [
	'queryGeneric',
	'mutationGeneric',
	'actionGeneric',
	'internalQueryGeneric',
	'internalMutationGeneric',
	'internalActionGeneric',
	'httpActionGeneric'
];

/** The module Confect generates with the implementation builders bound to the schema. */
export const CONFECT_GENERATED_SERVER = 'confect/_generated/server';

export const CONFECT_CONSTRUCTORS = {
	'@confect/core': ['FunctionSpec', 'GroupSpec'],
	[CONFECT_GENERATED_SERVER]: ['FunctionImpl', 'GroupImpl']
};

/** Packages that export the implementation builders without the schema binding. */
export const CONFECT_UNBOUND_CONSTRUCTORS = {
	'@confect/server': ['FunctionImpl', 'GroupImpl']
};

export const CONFECT_NATIVE_SPECS = [
	'publicQuery',
	'internalQuery',
	'publicPaginatedQuery',
	'internalPaginatedQuery',
	'publicMutation',
	'internalMutation',
	'publicAction',
	'internalAction',
	'publicNodeAction',
	'internalNodeAction'
];

export const CONFECT_PLAIN_SPECS = [
	'convexPublicQuery',
	'convexInternalQuery',
	'convexPublicMutation',
	'convexInternalMutation',
	'convexPublicAction',
	'convexInternalAction',
	'convexPublicNodeAction',
	'convexInternalNodeAction'
];

export const CONFECT_LIBRARY_FUNCTIONS = {
	'authComponent.triggersApi()': ['auth:onCreate', 'auth:onUpdate', 'auth:onDelete'],
	'autumn.api()': ['autumn:createCustomer']
};

export const PLAIN_HTTP_ROUTES = {
	'/files/inline':
		'A Confect HTTP handler cannot call the files-control mutation consumeDownloadGrantForUrl, which resolves the grant.',
	'/resend-webhook':
		'resend.handleResendEventWebhook takes the Convex action context and the request as they arrive.',
	...Object.fromEntries(
		['/uploads/aiChat', '/uploads/support', '/uploads/profileImage'].map((path) => [
			path,
			'storeFile of @convex-dev/agent takes the Convex action context with storage, and the route reads the raw request body as a stream.'
		])
	)
};

export const PLAIN_COMPONENT_REPLACEMENTS = [
	{
		file: 'packages/backend/confect/files/__tests__/uploadRoute.test.ts',
		name: 'finalizeUpload',
		builder: 'mutationGeneric',
		reason:
			'Replaces finalizeUpload of the files-control component, which Confect cannot author until issue 1763.'
	},
	{
		file: 'packages/backend/confect/files/__tests__/uploadRoute.test.ts',
		name: 'deleteStorageFile',
		builder: 'actionGeneric',
		reason:
			'Replaces deleteStorageFile of the files-control component, which Confect cannot author until issue 1763.'
	},
	{
		file: 'packages/backend/confect/files/__tests__/vacuum.test.ts',
		name: 'deleteFiles',
		builder: 'mutationGeneric',
		reason:
			'Replaces deleteFiles of the agent component, which Confect cannot author until issue 1763.'
	}
];

export const UNCHECKED_ACCESS_PATHS = {
	'**/*.test.ts':
		'Tests probe the access middleware with groups that lack it on purpose, such as policies.test.ts.',
	'**/__tests__/**':
		'Tests probe the access middleware with groups that lack it on purpose, such as policies.test.ts.'
};
