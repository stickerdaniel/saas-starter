type BuildEnv = Partial<Record<string, string>>;

/**
 * The adapter a build uses. Workers Builds sets WORKERS_CI and selects the pinned
 * adapter-cloudflare directly. NODE_ADAPTER=1 opts into adapter-node for self-hosted
 * (Coolify/Nixpacks) builds. Pages sets CF_PAGES, which adapter-auto 9 does not recognize, so
 * a Pages build without VERCEL also selects adapter-cloudflare. VERCEL and every other host go
 * through adapter-auto.
 */
export function buildAdapter(env: BuildEnv = process.env): 'cloudflare' | 'node' | 'auto' {
	if (env.WORKERS_CI) return 'cloudflare';
	if (env.NODE_ADAPTER === '1') return 'node';
	if (env.CF_PAGES && !env.VERCEL) return 'cloudflare';
	return 'auto';
}

/**
 * Whether the selected adapter deploys to Cloudflare. Those builds read their environment
 * from the Worker binding that `varlock-wrangler` uploads; every other target embeds the
 * resolved manifest in the server bundle instead.
 */
export function isCloudflareBuild(env: BuildEnv = process.env): boolean {
	return buildAdapter(env) === 'cloudflare';
}
