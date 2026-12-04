import type { PageRouteId } from '$app/types';
import {
	DEFAULT_LANGUAGE,
	SUPPORTED_LANGUAGES,
	isSupportedLanguage
} from '@repo/product-config/src/i18n/languages.ts';
import { LEGAL_CONTENT_DATES } from '#lib/content/legal-content-dates.js';

type MarketingPathSuffix<Id> = Id extends `/[[lang]]/(marketing)${infer Suffix}` ? Suffix : never;
export type PublicMarketingPathSuffix = MarketingPathSuffix<PageRouteId>;
type RouteKey<Suffix extends string> = Suffix extends `/${infer Key}` ? Key : 'home';
export type PublicMarketingRouteKey = RouteKey<PublicMarketingPathSuffix>;

export interface PublicMarketingRouteDefinition {
	key: PublicMarketingRouteKey;
	pathSuffix: PublicMarketingPathSuffix;
	agentLabel: string;
	agentDescription: string;
	lastModified?: string;
}

export interface MatchedPublicMarketingRoute {
	lang: string;
	routeKey: PublicMarketingRouteKey;
}

const ROUTES_BY_KEY = {
	home: {
		key: 'home',
		pathSuffix: '',
		agentLabel: 'Home',
		agentDescription: 'product overview, positioning, and core integrations'
	},
	pricing: {
		key: 'pricing',
		pathSuffix: '/pricing',
		agentLabel: 'Pricing',
		agentDescription: 'pricing tiers, included features, and billing notes'
	},
	about: {
		key: 'about',
		pathSuffix: '/about',
		agentLabel: 'About',
		agentDescription: 'who publishes the product and what it does'
	},
	contact: {
		key: 'contact',
		pathSuffix: '/contact',
		agentLabel: 'Contact',
		agentDescription: 'provider address, email, and support chat'
	},
	privacy: {
		key: 'privacy',
		pathSuffix: '/privacy',
		agentLabel: 'Privacy Policy',
		agentDescription: 'how personal data is collected, used, and protected',
		lastModified: LEGAL_CONTENT_DATES.privacy
	},
	terms: {
		key: 'terms',
		pathSuffix: '/terms',
		agentLabel: 'Terms of Service',
		agentDescription: 'terms and conditions for using the service',
		lastModified: LEGAL_CONTENT_DATES.terms
	},
	impressum: {
		key: 'impressum',
		pathSuffix: '/impressum',
		agentLabel: 'Impressum',
		agentDescription: 'provider identification and contact details',
		lastModified: LEGAL_CONTENT_DATES.impressum
	}
} satisfies {
	[Suffix in PublicMarketingPathSuffix as RouteKey<Suffix>]: PublicMarketingRouteDefinition & {
		key: RouteKey<Suffix>;
		pathSuffix: Suffix;
	};
};

export const PUBLIC_MARKETING_ROUTES: PublicMarketingRouteDefinition[] =
	/* @__PURE__ */ Object.values(ROUTES_BY_KEY);

const SECTIONS = 'pricing|about|contact|privacy|terms|impressum';
const PAGE_PATH = new RegExp(`^/([a-z]{2})(?:/(${SECTIONS}))?$`);
const MARKDOWN_ALIAS_PATH = new RegExp(`^/([a-z]{2})/(index|${SECTIONS})\\.md$`);

function toMatchedRoute(lang: string | undefined, section: string | undefined) {
	if (!isSupportedLanguage(lang)) return null;
	return { lang, routeKey: (section ?? 'home') as PublicMarketingRouteKey };
}

export function matchPublicMarketingRoute(pathname: string): MatchedPublicMarketingRoute | null {
	const normalizedPath = pathname !== '/' ? pathname.replace(/\/+$/, '') : pathname;
	const [, lang, section] = normalizedPath.match(PAGE_PATH) ?? [];
	return toMatchedRoute(lang, section);
}

/** The registered page behind a Markdown address: `/{lang}/index.md` or `/{lang}/{section}.md`. */
export function matchPublicMarketingMarkdownAlias(
	pathname: string
): (MatchedPublicMarketingRoute & { pagePath: string }) | null {
	const [, lang, name] = pathname.match(MARKDOWN_ALIAS_PATH) ?? [];
	const section = name === 'index' ? undefined : name;
	const route = toMatchedRoute(lang, section);
	return route && { ...route, pagePath: section ? `/${route.lang}/${section}` : `/${route.lang}` };
}

/** The Markdown address of a registered page, such as `/en/pricing.md` for `/en/pricing`. */
export function getMarketingMarkdownAliasPath(lang: string, routeKey: PublicMarketingRouteKey) {
	return `/${lang}/${routeKey === 'home' ? 'index' : routeKey}.md`;
}

export function getLocalizedMarketingUrl(
	origin: string,
	languageCode: string,
	pathSuffix: PublicMarketingPathSuffix
): string {
	const baseOrigin = origin.replace(/\/$/, '');
	return pathSuffix
		? `${baseOrigin}/${languageCode}${pathSuffix}`
		: `${baseOrigin}/${languageCode}`;
}

export function getDefaultLanguageMarketingUrl(
	origin: string,
	pathSuffix: PublicMarketingPathSuffix
): string {
	return getLocalizedMarketingUrl(origin, DEFAULT_LANGUAGE, pathSuffix);
}

export function getLocalizedMarketingUrls(origin: string): string[] {
	return SUPPORTED_LANGUAGES.flatMap((language) =>
		PUBLIC_MARKETING_ROUTES.map(({ pathSuffix }) =>
			getLocalizedMarketingUrl(origin, language.code, pathSuffix)
		)
	);
}
