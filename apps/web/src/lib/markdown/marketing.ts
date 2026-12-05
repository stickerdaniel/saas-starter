import type {
	MarketingMarkdownDocument,
	MarketingMarkdownRenderContext,
	MarketingMarkdownSection
} from './types';
import {
	encodeMarkdownLiteral,
	renderMarkdownText,
	renderPlainText,
	type MarketingMarkdownContent
} from './literals';
import {
	getLocalizedMarketingUrl,
	getMarketingMarkdownAliasPath,
	PUBLIC_MARKETING_ROUTES,
	type PublicMarketingRouteKey
} from '#lib/marketing/public-routes.js';
import { marketingMarkdown as home } from '../../routes/[[lang]]/(marketing)/page.md';
import { marketingMarkdown as about } from '../../routes/[[lang]]/(marketing)/about/page.md';
import { marketingMarkdown as contact } from '../../routes/[[lang]]/(marketing)/contact/page.md';
import { marketingMarkdown as impressum } from '../../routes/[[lang]]/(marketing)/impressum/page.md';
import { marketingMarkdown as pricing } from '../../routes/[[lang]]/(marketing)/pricing/page.md';
import { marketingMarkdown as privacy } from '../../routes/[[lang]]/(marketing)/privacy/page.md';
import { marketingMarkdown as terms } from '../../routes/[[lang]]/(marketing)/terms/page.md';
import { DEFAULT_LANGUAGE, SUPPORTED_LANGUAGES } from '@repo/product-config/src/i18n/languages.ts';
import { LEGAL_CONFIG } from '@repo/product-config/src/config/legal.ts';
import llmsTemplate from '#lib/content/llms.txt?raw';
import { renderAuthoredTemplate } from '@repo/backend/shared/content/authored-template.ts';
import { MCP_SERVER, MCP_SERVER_CARD_PATH } from '@repo/backend/shared/mcp/server.ts';
import { isIsoCalendarDate } from '#lib/content/legal-metadata.js';
import {
	getRepositoryDocumentUrl,
	getRepositoryUrl
} from '@repo/product-config/src/config/site.ts';
import { prefersMarkdownHeader } from '#lib/http/accept.js';
import { appendVary } from '#lib/http/vary.js';
import type { DocsDiscoveryEntry } from '#lib/docs/engine.js';

export const MARKDOWN_CONTENT_TYPE = 'text/markdown; charset=utf-8';
const TEXT_CONTENT_TYPE = 'text/plain; charset=utf-8';
export const PUBLIC_DATA_CACHE_CONTROL =
	'public, max-age=0, s-maxage=300, stale-while-revalidate=300';
// Markdown is served on URLs that also serve HTML, negotiated via Accept.
// CF Edge (and most shared caches) ignore Vary, so a public cache would key
// one variant under the URL and serve it for the other Accept value, poisoning
// HTML responses with Markdown (and vice versa). Keep Markdown out of shared
// caches; browsers may still cache it privately.
export const MARKDOWN_CACHE_CONTROL = 'private, max-age=300, stale-while-revalidate=300';

interface PublicMarkdownNotFoundContext {
	origin: string;
	lang: string;
	head?: boolean;
}

function quoteFrontmatterValue(value: MarketingMarkdownContent): string {
	return JSON.stringify(renderPlainText(value));
}

function renderMarkdownBlock(value: MarketingMarkdownContent): string {
	const markdown = renderMarkdownText(value);
	if (typeof value !== 'string' && markdown === '<br>') {
		throw new Error('A standalone marketing markdown block must not contain only a line break.');
	}
	return markdown;
}

function renderSection(section: MarketingMarkdownSection): string {
	const parts: string[] = [`## ${renderMarkdownText(section.heading)}`];

	for (const paragraph of section.paragraphs ?? []) {
		parts.push(renderMarkdownBlock(paragraph));
	}

	if (section.bullets?.length) {
		parts.push(section.bullets.map((bullet) => `- ${renderMarkdownText(bullet)}`).join('\n'));
	}

	if (section.links?.length) {
		parts.push(
			section.links
				.map((link) => {
					const label = renderMarkdownText(link.label);
					const description = link.description ? renderMarkdownText(link.description) : undefined;
					return description
						? `- [${label}](${link.href}): ${description}`
						: `- [${label}](${link.href})`;
				})
				.join('\n')
		);
	}

	return parts.join('\n\n');
}

const MARKETING_DOCUMENTS = {
	home,
	pricing,
	about,
	contact,
	privacy,
	terms,
	impressum
} satisfies Record<PublicMarketingRouteKey, MarketingMarkdownDocument>;

export function getMarketingMarkdownDocument(routeKey: PublicMarketingRouteKey) {
	return MARKETING_DOCUMENTS[routeKey];
}

export function isMarkdownRequest(request: Request): boolean {
	return prefersMarkdownHeader(request.headers.get('accept'));
}

export function renderMarketingMarkdown(
	document: MarketingMarkdownDocument,
	context: MarketingMarkdownRenderContext
): string {
	const canonicalPath = document.canonicalPath ?? context.pathname;
	const canonical = new URL(canonicalPath, context.origin).toString();
	const frontmatterEntries: Array<[string, MarketingMarkdownContent]> = [
		['title', document.title],
		['description', document.description],
		['canonical', canonical],
		['route', context.pathname],
		['lang_served', context.lang],
		['content_language', 'en'],
		['content_type', 'marketing-page']
	];

	if (document.robots) {
		frontmatterEntries.push(['robots', document.robots]);
	}

	const frontmatter = [
		'---',
		...frontmatterEntries.map(([key, value]) => `${key}: ${quoteFrontmatterValue(value!)}`),
		'---'
	].join('\n');

	const body = [
		`# ${renderMarkdownText(document.title)}`,
		renderMarkdownBlock(document.description),
		...document.sections.map((section) => renderSection(section))
	].join('\n\n');

	return `${frontmatter}\n\n${body}\n`;
}

export function createMarketingMarkdownResponse(
	document: MarketingMarkdownDocument,
	context: MarketingMarkdownRenderContext
): Response {
	return new Response(renderMarketingMarkdown(document, context), {
		status: 200,
		headers: {
			'Content-Type': MARKDOWN_CONTENT_TYPE,
			'Cache-Control': MARKDOWN_CACHE_CONTROL,
			Vary: 'Accept'
		}
	});
}

export function createMarkdownNotAcceptableResponse(): Response {
	return new Response('Not Acceptable', {
		status: 406,
		headers: {
			'Content-Type': TEXT_CONTENT_TYPE,
			'Cache-Control': 'no-store',
			Vary: 'Accept'
		}
	});
}

export function renderPublicMarkdownNotFound(origin: string, lang: string): string {
	const homeUrl = getLocalizedMarketingUrl(origin, lang, '');
	const baseOrigin = origin.replace(/\/$/, '');
	return [
		'# 404 Not Found',
		'',
		'No public page exists at this URL.',
		'',
		`- [Read the public page index](${baseOrigin}/llms.txt)`,
		`- [Open the localized homepage](${homeUrl})`,
		`- [Inspect the sitemap](${baseOrigin}/sitemap.xml)`,
		''
	].join('\n');
}

export function createPublicMarkdownNotFoundResponse(
	originalResponse: Response,
	context: PublicMarkdownNotFoundContext
): Response {
	const headers = new Headers(originalResponse.headers);
	for (const name of ['Content-Length', 'Content-Encoding', 'ETag', 'Last-Modified', 'Link']) {
		headers.delete(name);
	}
	headers.set('Content-Type', MARKDOWN_CONTENT_TYPE);
	headers.set('Content-Language', 'en');
	headers.set('Cache-Control', 'no-store');
	appendVary(headers, 'Accept');

	return new Response(
		context.head ? null : renderPublicMarkdownNotFound(context.origin, context.lang),
		{
			status: 404,
			statusText: 'Not Found',
			headers
		}
	);
}

function xmlEscape(value: string): string {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&apos;');
}

function renderDocsSection(docs: readonly DocsDiscoveryEntry[]): string {
	if (docs.length === 0) return '';
	const pages = docs.map(({ title, description, markdownUrl }) => {
		const link = `- [${encodeMarkdownLiteral(title)}](${markdownUrl})`;
		return description ? `${link}: ${encodeMarkdownLiteral(description)}` : link;
	});
	return `\n\n## Documentation\n\n${pages.join('\n')}`;
}

function renderDeveloperGuide(docs: readonly DocsDiscoveryEntry[]): string {
	if (docs.length === 0) return '';
	return `\n- [Developer guide](${getRepositoryDocumentUrl('docs/README.md')}): setup, deployment, architecture, and feature documentation`;
}

export function renderLlmsTxt(origin: string, docs: readonly DocsDiscoveryEntry[] = []): string {
	const baseOrigin = origin.replace(/\/$/, '');
	const canonicalPages =
		PUBLIC_MARKETING_ROUTES.map(
			(route) =>
				`- [${route.agentLabel}](${baseOrigin}${getMarketingMarkdownAliasPath(DEFAULT_LANGUAGE, route.key)}): ${route.agentDescription}`
		).join('\n') + renderDocsSection(docs);

	return renderAuthoredTemplate('llms.txt', llmsTemplate, {
		AGENT_INSTRUCTIONS_URL: getRepositoryDocumentUrl('AGENTS.md'),
		BRAND_NAME: encodeMarkdownLiteral(LEGAL_CONFIG.brandName),
		CANONICAL_PAGES: canonicalPages,
		DEVELOPER_GUIDE: renderDeveloperGuide(docs),
		MCP_PROTOCOL_VERSION: MCP_SERVER.protocolVersion,
		MCP_SERVER_CARD_URL: `${baseOrigin}${MCP_SERVER_CARD_PATH}`,
		REPOSITORY_URL: getRepositoryUrl()
	});
}

export function createLlmsTxtResponse(
	origin: string,
	docs: readonly DocsDiscoveryEntry[] = []
): Response {
	return new Response(renderLlmsTxt(origin, docs), {
		status: 200,
		headers: {
			'Content-Type': TEXT_CONTENT_TYPE,
			'Cache-Control': PUBLIC_DATA_CACHE_CONTROL
		}
	});
}

export function renderRobotsTxt(origin: string): string {
	const baseOrigin = origin.replace(/\/$/, '');
	return [
		'User-agent: *',
		'Allow: /',
		'',
		'Disallow: /api/',
		'',
		`Sitemap: ${baseOrigin}/sitemap.xml`,
		''
	].join('\n');
}

export function createRobotsTxtResponse(origin: string): Response {
	return new Response(renderRobotsTxt(origin), {
		status: 200,
		headers: {
			'Content-Type': TEXT_CONTENT_TYPE,
			'Cache-Control': PUBLIC_DATA_CACHE_CONTROL
		}
	});
}

export function renderSitemapXml(origin: string, docs: readonly DocsDiscoveryEntry[] = []): string {
	const baseOrigin = origin.replace(/\/$/, '');

	const urlEntries = PUBLIC_MARKETING_ROUTES.flatMap(({ pathSuffix, lastModified }) => {
		if (lastModified && !isIsoCalendarDate(lastModified)) {
			throw new Error(`Invalid sitemap lastModified date: ${lastModified}`);
		}
		const alternates = [
			...SUPPORTED_LANGUAGES.map(
				(language) =>
					`    <xhtml:link rel="alternate" hreflang="${language.code}" href="${xmlEscape(
						getLocalizedMarketingUrl(baseOrigin, language.code, pathSuffix)
					)}"/>`
			),
			`    <xhtml:link rel="alternate" hreflang="x-default" href="${xmlEscape(
				getLocalizedMarketingUrl(baseOrigin, DEFAULT_LANGUAGE, pathSuffix)
			)}"/>`
		].join('\n');

		return SUPPORTED_LANGUAGES.map((language) => {
			const loc = xmlEscape(getLocalizedMarketingUrl(baseOrigin, language.code, pathSuffix));
			const lastModifiedElement = lastModified ? `\n    <lastmod>${lastModified}</lastmod>` : '';
			return `  <url>\n    <loc>${loc}</loc>${lastModifiedElement}\n${alternates}\n  </url>`;
		});
	});
	const docsEntries = docs.map(({ url }) => `  <url>\n    <loc>${xmlEscape(url)}</loc>\n  </url>`);

	return [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
		...urlEntries,
		...docsEntries,
		'</urlset>',
		''
	].join('\n');
}

export function createSitemapXmlResponse(
	origin: string,
	docs: readonly DocsDiscoveryEntry[] = []
): Response {
	return new Response(renderSitemapXml(origin, docs), {
		status: 200,
		headers: {
			'Content-Type': 'application/xml; charset=utf-8',
			'Cache-Control': PUBLIC_DATA_CACHE_CONTROL
		}
	});
}
