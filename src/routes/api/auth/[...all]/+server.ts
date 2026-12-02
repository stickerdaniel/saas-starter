import { PUBLIC_CONVEX_SITE_URL } from '$app/env/public';
import { createSvelteKitHandler } from '@mmailaender/convex-better-auth-svelte/sveltekit';
import type { RequestHandler } from '@sveltejs/kit';
import { buildIdentityHeaders, proxyAuthRequest } from '#lib/server/auth-proxy.js';

const { GET: rawGet, POST: rawPost } = createSvelteKitHandler({
	convexSiteUrl: PUBLIC_CONVEX_SITE_URL
});

const [discovery] = Object.values(
	import.meta.glob('/static/.well-known/e2e-config.json', {
		eager: true,
		query: '?raw',
		import: 'default'
	})
);
const identity = buildIdentityHeaders(discovery, PUBLIC_CONVEX_SITE_URL);

export const GET: RequestHandler = (event) => proxyAuthRequest(rawGet, event, identity);
export const POST: RequestHandler = (event) => proxyAuthRequest(rawPost, event, identity);
