import { error } from '@sveltejs/kit';
import { PUBLIC_CONVEX_SITE_URL } from '$app/env/public';
import { forwardToMcpEndpoint, mcpResourceAt } from '#lib/server/mcp-resource.js';
import type { RequestHandler } from './$types';

const forward: RequestHandler = async (event) => {
	const resource = await mcpResourceAt(event.url.origin, PUBLIC_CONVEX_SITE_URL, event.fetch);
	if (resource === undefined) error(404);
	return forwardToMcpEndpoint(event.request, PUBLIC_CONVEX_SITE_URL, fetch);
};

export const GET = forward;
export const POST = forward;
export const DELETE = forward;
export const OPTIONS = forward;
