// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { MCP_SERVER } from '@repo/backend/shared/mcp/server.ts';
import { GET as getResourceMetadata } from '../../routes/.well-known/oauth-protected-resource/[...path]/+server';
import { GET as getServerCard } from '../../routes/.well-known/mcp/server-card.json/+server';
import { POST as postMcp } from '../../routes/mcp/+server';

const CONVEX_SITE = 'https://backend.convex.site';
const APP = 'https://app.example.com';

vi.mock('$app/env/public', () => ({
	PUBLIC_CONVEX_SITE_URL: 'https://backend.convex.site',
	PUBLIC_SITE_URL: 'https://app.example.com'
}));

const metadataFor = (resource: string) => ({
	resource,
	authorization_servers: [`${APP}/api/auth`],
	scopes_supported: ['mcp:read', 'mcp:write', 'offline_access'],
	bearer_methods_supported: ['header']
});

const backend = (resource: string | null, status = 200) =>
	vi.fn(async (input: RequestInfo | URL) => {
		const url = input instanceof Request ? input.url : input.toString();
		if (url !== `${CONVEX_SITE}/.well-known/oauth-protected-resource/mcp` || resource === null) {
			return new Response('Not found', { status: 404 });
		}
		if (status !== 200) return new Response('Unavailable', { status });
		return Response.json(metadataFor(resource), {
			headers: { 'Cache-Control': 'public, max-age=15', 'Access-Control-Allow-Origin': '*' }
		});
	});

const event = (path: string, fetch: typeof globalThis.fetch, params: Record<string, string> = {}) =>
	({ url: new URL(path, APP), params, fetch }) as unknown as RequestEvent<never, never>;

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('protected resource metadata on the app origin', () => {
	it.each(['', 'mcp'])(
		'serves the backend document at path %j when the resource is here',
		async (path) => {
			const response = await getResourceMetadata(
				event(`/.well-known/oauth-protected-resource/${path}`, backend(`${APP}/mcp`), { path })
			);

			expect(response.status).toBe(200);
			expect(await response.json()).toEqual(metadataFor(`${APP}/mcp`));
			expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
		}
	);

	it('answers 404 while the backend names its own origin as the resource', async () => {
		await expect(
			getResourceMetadata(
				event('/.well-known/oauth-protected-resource/mcp', backend(`${CONVEX_SITE}/mcp`), {
					path: 'mcp'
				})
			)
		).rejects.toMatchObject({ status: 404 });
	});

	it('answers 404 for other paths and when the backend has no document', async () => {
		await expect(
			getResourceMetadata(
				event('/.well-known/oauth-protected-resource/other', backend(`${APP}/mcp`), {
					path: 'other'
				})
			)
		).rejects.toMatchObject({ status: 404 });
		await expect(
			getResourceMetadata(
				event('/.well-known/oauth-protected-resource/mcp', backend(null), { path: 'mcp' })
			)
		).rejects.toMatchObject({ status: 404 });
	});
});

describe('MCP server card', () => {
	it('names the endpoint from the backend metadata', async () => {
		const response = await getServerCard(
			event('/.well-known/mcp/server-card.json', backend(`${CONVEX_SITE}/mcp`))
		);
		const card = await response.json();

		expect(card).toMatchObject({
			name: `com.example.app/${MCP_SERVER.name}`,
			websiteUrl: `${APP}/`,
			remotes: [
				{
					type: 'streamable-http',
					url: `${CONVEX_SITE}/mcp`,
					supportedProtocolVersions: ['2026-07-28']
				}
			]
		});
	});
});

describe('MCP endpoint on the app origin', () => {
	it('forwards the call without cookies and returns the backend answer without cookies', async () => {
		const upstream = vi.fn(async (input: RequestInfo | URL) => {
			const request = input as Request;
			return new Response(
				JSON.stringify({
					url: request.url,
					method: request.method,
					authorization: request.headers.get('Authorization'),
					protocol: request.headers.get('MCP-Protocol-Version'),
					cookie: request.headers.get('Cookie'),
					body: await request.text()
				}),
				{
					status: 401,
					headers: {
						'Content-Type': 'application/json',
						'WWW-Authenticate': 'Bearer resource_metadata="x"',
						'Set-Cookie': 'leak=1'
					}
				}
			);
		});
		vi.stubGlobal('fetch', upstream);
		const request = new Request(`${APP}/mcp`, {
			method: 'POST',
			headers: {
				Authorization: 'Bearer token',
				'Content-Type': 'application/json',
				'MCP-Protocol-Version': '2026-07-28',
				Cookie: 'session=secret'
			},
			body: '{"jsonrpc":"2.0","id":1,"method":"server/discover"}'
		});

		const response = await postMcp({
			request,
			url: new URL(request.url),
			fetch: backend(`${APP}/mcp`)
		} as unknown as RequestEvent<never, never>);

		expect(response.status).toBe(401);
		expect(response.headers.get('WWW-Authenticate')).toBe('Bearer resource_metadata="x"');
		expect(response.headers.get('Set-Cookie')).toBeNull();
		expect(await response.json()).toEqual({
			url: `${CONVEX_SITE}/mcp`,
			method: 'POST',
			authorization: 'Bearer token',
			protocol: '2026-07-28',
			cookie: null,
			body: '{"jsonrpc":"2.0","id":1,"method":"server/discover"}'
		});
	});

	it('answers 404 while the backend names its own origin as the resource', async () => {
		const upstream = vi.fn();
		vi.stubGlobal('fetch', upstream);
		const request = new Request(`${APP}/mcp`, { method: 'POST', body: '{}' });

		await expect(
			postMcp({
				request,
				url: new URL(request.url),
				fetch: backend(`${CONVEX_SITE}/mcp`)
			} as unknown as RequestEvent<never, never>)
		).rejects.toMatchObject({ status: 404 });
		expect(upstream).not.toHaveBeenCalled();
	});

	it('answers 502 without forwarding while the backend metadata fails', async () => {
		const upstream = vi.fn();
		vi.stubGlobal('fetch', upstream);
		const request = new Request(`${APP}/mcp`, { method: 'POST', body: '{}' });

		await expect(
			postMcp({
				request,
				url: new URL(request.url),
				fetch: backend(`${APP}/mcp`, 503)
			} as unknown as RequestEvent<never, never>)
		).rejects.toMatchObject({ status: 502 });
		expect(upstream).not.toHaveBeenCalled();
	});
});
