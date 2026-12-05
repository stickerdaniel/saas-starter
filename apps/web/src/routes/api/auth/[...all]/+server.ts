import { PUBLIC_CONVEX_SITE_URL } from '$app/env/public';
import { createSvelteKitHandler } from '@mmailaender/convex-better-auth-svelte/sveltekit';
import { identifiedAuthRouteHandlers } from '#lib/server/auth-proxy.js';
import { servedBuildIdentity } from '#lib/server/build-identity.js';

export const { GET, POST } = identifiedAuthRouteHandlers(
	createSvelteKitHandler({ convexSiteUrl: PUBLIC_CONVEX_SITE_URL }),
	servedBuildIdentity(),
	PUBLIC_CONVEX_SITE_URL
);
