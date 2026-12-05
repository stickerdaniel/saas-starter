import { error } from '@sveltejs/kit';
import { PUBLIC_CONVEX_SITE_URL } from '$app/env/public';
import { LEGAL_CONFIG } from '@repo/product-config/src/config/legal.ts';
import { getRepositoryUrl } from '@repo/product-config/src/config/site.ts';
import { MCP_SERVER } from '@repo/backend/shared/mcp/server.ts';
import { resolveSiteOrigin } from '#lib/config/site-origin.js';
import { PUBLIC_DATA_CACHE_CONTROL } from '#lib/markdown/marketing.js';
import { fetchMcpResource } from '#lib/server/mcp-resource.js';
import type { RequestHandler } from './$types';

const reversedHost = (origin: string) => new URL(origin).hostname.split('.').toReversed().join('.');

export const GET: RequestHandler = async ({ url, fetch }) => {
	const resource = await fetchMcpResource(PUBLIC_CONVEX_SITE_URL, fetch);
	if (resource === undefined) error(404);
	const origin = resolveSiteOrigin(url.origin);
	return Response.json(
		{
			$schema: 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json',
			name: `${reversedHost(origin)}/${MCP_SERVER.name}`,
			title: LEGAL_CONFIG.brandName,
			description: `Tools that act as the signed-in ${LEGAL_CONFIG.brandName} user. The client signs the user in through OAuth.`,
			version: MCP_SERVER.version,
			websiteUrl: `${origin}/`,
			repository: { source: 'github', url: getRepositoryUrl() },
			remotes: [
				{
					type: 'streamable-http',
					url: resource.url.href,
					supportedProtocolVersions: [MCP_SERVER.protocolVersion]
				}
			]
		},
		{
			headers: {
				'Access-Control-Allow-Origin': '*',
				'Cache-Control': PUBLIC_DATA_CACHE_CONTROL
			}
		}
	);
};
