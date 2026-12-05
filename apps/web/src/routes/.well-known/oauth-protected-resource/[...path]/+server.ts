import { error } from '@sveltejs/kit';
import { PUBLIC_CONVEX_SITE_URL } from '$app/env/public';
import { fetchMcpResource } from '#lib/server/mcp-resource.js';
import type { RequestHandler } from './$types';

const METADATA_PATHS = new Set(['', 'mcp']);
const FORWARDED_HEADERS = ['Content-Type', 'Cache-Control', 'Access-Control-Allow-Origin'];

export const GET: RequestHandler = async ({ params, url, fetch }) => {
	if (!METADATA_PATHS.has(params.path)) error(404);
	const resource = await fetchMcpResource(PUBLIC_CONVEX_SITE_URL, fetch);
	if (resource === undefined || resource.url.origin !== url.origin) error(404);
	const headers = new Headers();
	for (const name of FORWARDED_HEADERS) {
		const value = resource.headers.get(name);
		if (value !== null) headers.set(name, value);
	}
	return Response.json(resource.metadata, { headers });
};
