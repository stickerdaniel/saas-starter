export type ConsentDestination =
	{ kind: 'hosted'; host: string } | { kind: 'device'; app: string } | { kind: 'unknown' };

const isLoopback = (hostname: string) =>
	hostname === 'localhost' || hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(hostname);

const KNOWN_APP_SCHEMES = new Set([
	'claude',
	'cursor',
	'vscode',
	'vscode-insiders',
	'vscodium',
	'warp',
	'warppreview'
]);

const isPrivateUse = ({ protocol, host, pathname }: URL) =>
	/^[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+:$/.test(protocol) && host === '' && /^\/(?!\/)/.test(pathname);

function parseUrl(value: string): URL | null {
	try {
		return new URL(value);
	} catch {
		return null;
	}
}

function destinationOf(redirectUri: string): ConsentDestination {
	const url = parseUrl(redirectUri);
	if (url === null) return { kind: 'unknown' };
	const scheme = url.protocol.slice(0, -1);
	if (scheme === 'http' || scheme === 'https') {
		return isLoopback(url.hostname)
			? { kind: 'device', app: 'loopback' }
			: { kind: 'hosted', host: url.host };
	}
	return KNOWN_APP_SCHEMES.has(scheme) || isPrivateUse(url)
		? { kind: 'device', app: scheme }
		: { kind: 'unknown' };
}

export const consentDestination = (search: Pick<URLSearchParams, 'get'>): ConsentDestination =>
	destinationOf(search.get('redirect_uri') ?? '');

export const hasOneDestination = (redirectUris: readonly string[]) =>
	new Set(redirectUris.map((uri) => JSON.stringify(destinationOf(uri)))).size === 1;
