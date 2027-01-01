export function buildTrustedOrigins(): string[] {
	const siteUrl = process.env.SITE_URL;
	if (!siteUrl) return [];
	try {
		return [new URL(siteUrl).origin];
	} catch {
		throw new Error(`Invalid SITE_URL: "${siteUrl}". Expected a valid URL.`);
	}
}
