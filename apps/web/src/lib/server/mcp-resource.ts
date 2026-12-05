import { error } from '@sveltejs/kit';

const METADATA_PATH = '/.well-known/oauth-protected-resource/mcp';

const FORWARDED_REQUEST_HEADERS = new Set([
	'accept',
	'access-control-request-headers',
	'access-control-request-method',
	'authorization',
	'content-type',
	'last-event-id',
	'mcp-method',
	'mcp-name',
	'mcp-protocol-version',
	'origin'
]);

const DROPPED_RESPONSE_HEADERS = [
	'Connection',
	'Content-Encoding',
	'Content-Length',
	'Set-Cookie',
	'Transfer-Encoding'
];

export type McpResource = {
	readonly url: URL;
	readonly metadata: unknown;
	readonly headers: Headers;
};

export async function fetchMcpResource(
	convexSiteUrl: string,
	fetch: typeof globalThis.fetch
): Promise<McpResource | undefined> {
	const response = await fetch(`${convexSiteUrl}${METADATA_PATH}`, { credentials: 'omit' });
	if (response.status === 404) return undefined;
	if (!response.ok) error(502);
	const metadata: unknown = await response.json();
	const resource =
		typeof metadata === 'object' && metadata !== null && 'resource' in metadata
			? metadata.resource
			: undefined;
	if (typeof resource !== 'string' || !URL.canParse(resource)) return undefined;
	return { url: new URL(resource), metadata, headers: response.headers };
}

export async function mcpResourceAt(
	origin: string,
	convexSiteUrl: string,
	fetch: typeof globalThis.fetch
): Promise<McpResource | undefined> {
	const resource = await fetchMcpResource(convexSiteUrl, fetch);
	return resource?.url.origin === origin ? resource : undefined;
}

export async function forwardToMcpEndpoint(
	request: Request,
	convexSiteUrl: string,
	fetch: typeof globalThis.fetch
): Promise<Response> {
	const forwarded = new Request(`${convexSiteUrl}/mcp`, request);
	for (const name of request.headers.keys()) {
		if (!FORWARDED_REQUEST_HEADERS.has(name)) forwarded.headers.delete(name);
	}
	const upstream = await fetch(forwarded, { redirect: 'manual' });
	const responseHeaders = new Headers(upstream.headers);
	for (const name of DROPPED_RESPONSE_HEADERS) responseHeaders.delete(name);
	return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
}
