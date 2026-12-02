import { PUBLIC_CONVEX_SITE_URL } from '$app/env/public';
import { createSvelteKitHandler } from '@mmailaender/convex-better-auth-svelte/sveltekit';
import { identifiedAuthRouteHandlers } from '#lib/server/auth-proxy.js';

const [discovery] = Object.values(
	import.meta.glob('/static/.well-known/e2e-config.json', {
		eager: true,
		query: '?raw',
		import: 'default'
	})
);

export const { GET, POST } = identifiedAuthRouteHandlers(
	createSvelteKitHandler({ convexSiteUrl: PUBLIC_CONVEX_SITE_URL }),
	discovery,
	PUBLIC_CONVEX_SITE_URL
);
