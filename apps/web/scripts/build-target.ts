type BuildEnv = Partial<Record<string, string>>;

export const CLOUDFLARE_BUILDS = ['production', 'preview'] as const;
export type CloudflareBuild = (typeof CLOUDFLARE_BUILDS)[number];

function cloudflareBuild(env: BuildEnv): CloudflareBuild | null {
	const value = env.CLOUDFLARE_BUILD;
	if (!value) return null;
	if (!(CLOUDFLARE_BUILDS as readonly string[]).includes(value))
		throw new Error(`CLOUDFLARE_BUILD must be production or preview, not "${value}".`);
	return value as CloudflareBuild;
}

/**
 * The adapter a build uses. CLOUDFLARE_BUILD, set by the deploy stack, and WORKERS_CI, set by
 * Workers Builds, select the pinned adapter-cloudflare directly. NODE_ADAPTER=1 opts into
 * adapter-node for self-hosted (Coolify/Nixpacks) builds. Pages sets CF_PAGES, which adapter-auto
 * 9 does not recognize, so a Pages build without VERCEL also selects adapter-cloudflare. VERCEL
 * and every other host go through adapter-auto.
 */
export function buildAdapter(env: BuildEnv = process.env): 'cloudflare' | 'node' | 'auto' {
	if (cloudflareBuild(env) || env.WORKERS_CI) return 'cloudflare';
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

export function isDeployStackBuild(env: BuildEnv = process.env): boolean {
	return cloudflareBuild(env) !== null;
}

export function isPreviewBuild(env: BuildEnv = process.env): boolean {
	const build = cloudflareBuild(env);
	if (build) return build === 'preview';
	const branch = env.WORKERS_CI_BRANCH;
	return !!branch && branch !== (env.PRODUCTION_BRANCH || 'main');
}
