import { servedBuildIdentity } from '#lib/server/build-identity.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ platform }) =>
	new Response(servedBuildIdentity(platform?.env?.CF_VERSION_METADATA), {
		headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
	});
