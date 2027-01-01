import type { PageRouteId } from '$app/types';
import { SUPPORTED_LANGUAGES } from '@repo/product-config/src/i18n/languages.ts';

type ReportedSegment<Segment extends string> = Segment extends '' | '[[lang]]' | `(${string})`
	? ''
	: `/${Segment}`;
type ReportedSegments<Id extends string> = Id extends `${infer Segment}/${infer Rest}`
	? `${ReportedSegment<Segment>}${ReportedSegments<Rest>}`
	: ReportedSegment<Id>;
type ReportedPath<Id extends string> = ReportedSegments<Id> extends '' ? '/' : ReportedSegments<Id>;

/**
 * Every page route but the `[...path]` catch-alls, keyed by its route id, with the path it is
 * reported as. Paths that match none of these are reported as `/404`, so text someone
 * typed into a URL (a catch-all route renders anything) never reaches analytics.
 *
 * A route with a `[param]` segment is reported with the placeholder, not the value; if
 * a param holds personal data, that is the behaviour you want. A final `[...rest]`
 * segment stands for zero or more segments.
 */
const ANALYTICS_ROUTES = {
	'/[[lang]]/(marketing)': '/',
	'/[[lang]]/(auth)/accept-invitation/[id]': '/accept-invitation/[id]',
	'/[[lang]]/(auth)/email-change': '/email-change',
	'/[[lang]]/(auth)/email-verified': '/email-verified',
	'/[[lang]]/(auth)/forgot-password': '/forgot-password',
	'/[[lang]]/(auth)/oauth/consent': '/oauth/consent',
	'/[[lang]]/(auth)/passkey-setup': '/passkey-setup',
	'/[[lang]]/(auth)/reset-password': '/reset-password',
	'/[[lang]]/(auth)/signin': '/signin',
	'/[[lang]]/(auth)/signup': '/signup',
	'/[[lang]]/(marketing)/about': '/about',
	'/[[lang]]/(marketing)/contact': '/contact',
	'/[[lang]]/(marketing)/impressum': '/impressum',
	'/[[lang]]/(marketing)/pricing': '/pricing',
	'/[[lang]]/(marketing)/privacy': '/privacy',
	'/[[lang]]/(marketing)/terms': '/terms',
	'/[[lang]]/(docs)/docs/[...slug]': '/docs/[...slug]',
	'/[[lang]]/admin': '/admin',
	'/[[lang]]/admin/audit-log': '/admin/audit-log',
	'/[[lang]]/admin/dashboard': '/admin/dashboard',
	'/[[lang]]/admin/licenses': '/admin/licenses',
	'/[[lang]]/admin/settings': '/admin/settings',
	'/[[lang]]/admin/support': '/admin/support',
	'/[[lang]]/admin/users': '/admin/users',
	'/[[lang]]/app': '/app',
	'/[[lang]]/app/ai-chat': '/app/ai-chat',
	'/[[lang]]/app/community-chat': '/app/community-chat',
	'/[[lang]]/app/settings': '/app/settings',
	'/[[lang]]/shadcn-demo': '/shadcn-demo'
} satisfies {
	[Id in Exclude<PageRouteId, `${string}/[...path]`>]: ReportedPath<Id>;
};

export const NOT_FOUND_PATH = '/404';

const LANGUAGE_CODES = new Set<string>(SUPPORTED_LANGUAGES.map((language) => language.code));
const TEMPLATES = Object.values(ANALYTICS_ROUTES).map((route) => route.split('/').filter(Boolean));

function matchTemplate(segments: string[]): string[] | undefined {
	for (const template of TEMPLATES) {
		const rest = template.at(-1)?.startsWith('[...') ?? false;
		const fixed = rest ? template.slice(0, -1) : template;
		if (rest ? segments.length < fixed.length : segments.length !== fixed.length) continue;
		const matches = fixed.every(
			(part, index) => part === segments[index] || /^\[[^\]]+\]$/.test(part)
		);
		if (matches) return template;
	}
	return undefined;
}

/** The path to report for a raw pathname: a known route (placeholders for params) or `/404`. */
export function reportedPath(pathname: string): string {
	const segments = pathname.split('/').filter(Boolean);
	const [first] = segments;
	const locale = first && LANGUAGE_CODES.has(first) ? first : undefined;
	const rest = locale ? segments.slice(1) : segments;
	const template = matchTemplate(rest);
	if (!template) return NOT_FOUND_PATH;
	const path = [...(locale ? [locale] : []), ...template].join('/');
	return `/${path}`;
}
