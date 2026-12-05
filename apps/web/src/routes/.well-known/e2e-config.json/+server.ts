import { env } from 'cloudflare:workers';
import { servedBuildIdentity } from '#lib/server/build-identity.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = () =>
	new Response(servedBuildIdentity(env.CF_VERSION_METADATA), {
		headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
	});
