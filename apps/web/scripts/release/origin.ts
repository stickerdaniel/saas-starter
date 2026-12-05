import { normalizeSiteOrigin } from '../../src/lib/config/origin';
import { DeploymentError } from './execution';

export interface SiteTarget {
	readonly isPreview: boolean;
	readonly siteUrl: string | null;
}

/** Resolve the canonical origin before deployment mutates any remote service. */
export function resolveDeploymentSiteOrigin(
	site: SiteTarget,
	env: NodeJS.ProcessEnv = process.env
): string {
	if (site.isPreview) {
		if (!site.siteUrl) {
			throw new DeploymentError(
				'configuration',
				'Preview builds require a platform preview URL for canonical metadata.'
			);
		}
		return normalizeSiteOrigin(site.siteUrl);
	}

	const publicSiteUrl = env.PUBLIC_SITE_URL ? normalizeSiteOrigin(env.PUBLIC_SITE_URL) : undefined;
	const siteUrl = env.SITE_URL ? normalizeSiteOrigin(env.SITE_URL) : undefined;
	if (publicSiteUrl && siteUrl && publicSiteUrl !== siteUrl) {
		throw new DeploymentError(
			'configuration',
			`PUBLIC_SITE_URL (${publicSiteUrl}) conflicts with SITE_URL (${siteUrl}).`
		);
	}
	const origin =
		publicSiteUrl ?? siteUrl ?? (site.siteUrl ? normalizeSiteOrigin(site.siteUrl) : undefined);
	if (!origin) {
		throw new DeploymentError(
			'configuration',
			'Production builds require PUBLIC_SITE_URL, SITE_URL, or a platform URL.'
		);
	}
	return origin;
}
