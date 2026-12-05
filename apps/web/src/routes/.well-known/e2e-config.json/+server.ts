import { servedBuildIdentity } from '#lib/server/build-identity.js';
import { workerEnv } from '#lib/server/worker-env.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async () =>
	new Response(servedBuildIdentity((await workerEnv())?.CF_VERSION_METADATA), {
		headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
	});
