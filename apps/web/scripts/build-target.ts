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
 * Whether the deploy stack builds this Worker. Its build map sets CLOUDFLARE_BUILD, and its
 * SvelteKit provider packages the build with its own adapter. Those builds read their
 * environment from the Worker binding the stack uploads; every other build uses adapter-node
 * and embeds the resolved manifest in the server bundle instead.
 */
export function isCloudflareBuild(env: BuildEnv = process.env): boolean {
	return cloudflareBuild(env) !== null;
}

export function isPreviewBuild(env: BuildEnv = process.env): boolean {
	return cloudflareBuild(env) === 'preview';
}
