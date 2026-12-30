import type { RequestEvent } from '@sveltejs/kit';
import { resolveConvexToken } from '../convex-jwt';

interface Env {
	readonly UPSTREAM: { fetch: typeof fetch };
}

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
		const token = await resolveConvexToken(event);
		return Response.json({ token: token ?? null, written });
	}
};
