import { DEFAULT_LANGUAGE } from '@repo/product-config/src/i18n/languages.ts';

const PUBLIC_DISCOVERY_ROUTE_IDS = new Set([
	'/.well-known/e2e-config.json',
	'/llms.txt',
	'/robots.txt',
	'/sitemap.xml'
]);

export function isProtectedRoute(pathname: string): boolean {
	return /^\/[a-z]{2}\/app(?:\/|$)/.test(pathname);
}

export function isAdminRoute(pathname: string): boolean {
	return /^\/[a-z]{2}\/admin(?:\/|$)/.test(pathname);
}

/** The sign-in page that leads back to the page a signed-out visitor asked for. */
export function signInPath(pathname: string, search: string): string {
	const lang = pathname.match(/^\/([a-z]{2})\//)?.[1] ?? DEFAULT_LANGUAGE;
	return `/${lang}/signin?redirectTo=${encodeURIComponent(pathname + search)}`;
}

function usesPublicAuthSnapshot(routeId: string | null, pathname: string): boolean {
	if (isProtectedRoute(pathname) || isAdminRoute(pathname)) return false;
	if (routeId === '/[[lang]]/(marketing)/pricing') return false;
	return (
		PUBLIC_DISCOVERY_ROUTE_IDS.has(routeId ?? '') ||
		routeId === '/[[lang]]/[...path]' ||
		routeId?.startsWith('/[[lang]]/(marketing)') === true ||
		routeId?.startsWith('/[[lang]]/(docs)/') === true
	);
}

export function shouldUsePublicAuthSnapshot(input: {
	routeId: string | null;
	pathname: string;
	marketingMarkdown: boolean;
}): boolean {
	return input.marketingMarkdown || usesPublicAuthSnapshot(input.routeId, input.pathname);
}
