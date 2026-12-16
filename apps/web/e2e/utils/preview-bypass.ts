/**
 * Preview deployment bypass for Cloudflare Access.
 *
 * CF_ACCESS_CLIENT_ID + CF_ACCESS_CLIENT_SECRET send the two-header service token (per CF
 * docs); without them the headers are empty (local dev or public previews).
 */

export interface PreviewBypass {
	headers: Record<string, string>;
}

export function getPreviewBypass(): PreviewBypass {
	const cfClientId = process.env.CF_ACCESS_CLIENT_ID;
	const cfClientSecret = process.env.CF_ACCESS_CLIENT_SECRET;
	if (cfClientId && cfClientSecret) {
		return {
			headers: {
				'CF-Access-Client-Id': cfClientId,
				'CF-Access-Client-Secret': cfClientSecret
			}
		};
	}

	return { headers: {} };
}
