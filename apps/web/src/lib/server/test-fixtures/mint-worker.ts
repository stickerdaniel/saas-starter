import { AsyncLocalStorage } from 'node:async_hooks';
import type { RequestEvent } from '@sveltejs/kit';
import { resolveConvexToken } from '../convex-jwt';

interface Env {
	readonly UPSTREAM: { fetch: typeof fetch };
	readonly CLOCK: { fetch: typeof fetch };
}

const hostSleep = new AsyncLocalStorage<(ms: number) => Promise<unknown>>();
const workerSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = ((run: () => void, ms = 0) => {
	const sleep = hostSleep.getStore();
	if (!sleep || ms === 0) return workerSetTimeout(run, ms);
	void sleep(ms).then(run);
	return undefined;
}) as typeof setTimeout;

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const url = new URL(request.url);
		const written: string[] = [];
		const event = {
			url,
			request,
			cookies: {
				get: (name: string) => (name === 'better-auth.session_token' ? 'session' : undefined),
				set: (name: string) => written.push(name)
			},
			fetch: (path: string, init?: RequestInit) => {
				const upstream = new URL(path, 'http://upstream');
				for (const [name, value] of url.searchParams) upstream.searchParams.set(name, value);
				return env.UPSTREAM.fetch(upstream.href, init);
			}
		} as unknown as RequestEvent;
		const token = await hostSleep.run(
			(ms) => env.CLOCK.fetch(`http://clock/${url.search}&ms=${ms}`),
			() => resolveConvexToken(event)
		);
		return Response.json({ token: token ?? null, written });
	}
};
