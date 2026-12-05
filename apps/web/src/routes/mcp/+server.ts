import { PUBLIC_CONVEX_SITE_URL } from '$app/env/public';
import { forwardToMcpEndpoint } from '#lib/server/mcp-resource.js';
import type { RequestHandler } from './$types';

const forward: RequestHandler = ({ request }) =>
	forwardToMcpEndpoint(request, PUBLIC_CONVEX_SITE_URL, fetch);

export const GET = forward;
export const POST = forward;
export const DELETE = forward;
export const OPTIONS = forward;
