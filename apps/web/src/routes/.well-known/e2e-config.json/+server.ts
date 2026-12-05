import { servedBuildIdentity } from '#lib/server/build-identity.js';
import type { RequestHandler } from './$types';

const workerEnv = () =>
	import('cloudflare:workers').then(
		({ env }) => env,
		() => undefined
	);

export const GET: RequestHandler = async () =>
	new Response(servedBuildIdentity((await workerEnv())?.CF_VERSION_METADATA), {
		headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
	});
