export type ConsentDestination =
	{ kind: 'hosted'; host: string } | { kind: 'device' } | { kind: 'unknown' };

const isLoopback = (hostname: string) =>
	hostname === 'localhost' || hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(hostname);

const WEB_HANDLER_SCHEMES = new Set([
	'bitcoin',
	'cabal',
	'dat',
	'did',
	'doi',
	'dweb',
	'ethereum',
	'ftp',
	'ftps',
	'geo',
	'hyper',
	'im',
	'ipfs',
	'ipns',
	'irc',
	'ircs',
	'magnet',
	'mailto',
	'matrix',
	'mms',
	'news',
	'nntp',
	'openpgp4fpr',
	'payto',
	'sftp',
	'sip',
	'sms',
	'smsto',
	'ssb',
	'ssh',
	'tel',
	'urn',
	'webcal',
	'wtai',
	'xmpp'
]);

const BROWSER_SCHEMES = new Set([
	'alook',
	'brave',
	'brave-beta',
	'brave-nightly',
	'ddgquicklink',
	'dolphin',
	'firefox',
	'firefox-beta',
	'firefox-focus',
	'firefox-internal',
	'firefox-klar',
	'googlechrome',
	'googlechrome-x-callback',
	'googlechromes',
	'intent',
	'microsoft-edge',
	'microsoft-edge-holographic',
	'onionhttp',
	'onionhttps',
	'ucbrowser',
	'vivaldi',
	'yandexbrowser-open-url'
]);

const opensWebsite = (protocol: string) => {
	const scheme = protocol.slice(0, -1);
	return (
		scheme.startsWith('web+') ||
		/-https?$/.test(scheme) ||
		WEB_HANDLER_SCHEMES.has(scheme) ||
		BROWSER_SCHEMES.has(scheme)
	);
};

function parseUrl(value: string): URL | null {
	try {
		return new URL(value);
	} catch {
		return null;
	}
}

function destinationOf(redirectUri: string): ConsentDestination {
	const url = parseUrl(redirectUri);
	if (url === null || opensWebsite(url.protocol)) return { kind: 'unknown' };
	const web = url.protocol === 'http:' || url.protocol === 'https:';
	if (!web || isLoopback(url.hostname)) return { kind: 'device' };
	return { kind: 'hosted', host: url.host };
}

export const consentDestination = (search: Pick<URLSearchParams, 'get'>): ConsentDestination =>
	destinationOf(search.get('redirect_uri') ?? '');

export const hasOneDestination = (redirectUris: readonly string[]) =>
	new Set(redirectUris.map((uri) => JSON.stringify(destinationOf(uri)))).size === 1;
