// @vitest-environment node

/** The homepage head as the server renders it: one JSON-LD block with the legal identity. */

import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';
import { LEGAL_CONFIG, getLegalEmailAddress } from '@repo/product-config/src/config/legal.ts';
import { SITE_CONFIG, type SiteConfig } from '@repo/product-config/src/config/site.ts';

vi.mock('$app/state', () => ({
	page: { url: new URL('https://example.com/en'), params: { lang: 'en' } }
}));
vi.mock('$app/env/public', () => ({ PUBLIC_SITE_URL: 'https://example.com' }));

import SEOHead from './SEOHead.svelte';
import type { OgVideo } from './og-video';

function jsonLdBlocks(head: string): unknown[] {
	return [...head.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(
		([, json]) => JSON.parse(json!)
	);
}

describe('SEOHead indexing', () => {
	const head = (noindex: boolean) =>
		render(SEOHead, { props: { title: 'Page', description: 'Page description', noindex } }).head;

	it('keeps a noindex page out of crawlers without canonical or alternate links', () => {
		const html = head(true);
		expect(html).toContain('<meta name="robots" content="noindex, nofollow"');
		expect(html).not.toContain('rel="canonical"');
		expect(html).not.toContain('hreflang=');
		expect(html).not.toContain('property="og:url"');
		expect(html).not.toContain('type="text/markdown"');
	});

	it('gives an indexable page its canonical and alternate links and no robots block', () => {
		const html = head(false);
		expect(html).not.toContain('name="robots"');
		expect(html).toContain('<link rel="canonical" href="https://example.com/en"');
		expect(html).toContain('hreflang="x-default"');
		expect(html).toContain(
			'<link rel="alternate" type="text/markdown" href="https://example.com/en/index.md"'
		);
	});
});

describe('SEOHead titles', () => {
	const titles = (tabTitle?: string) => {
		const { head } = render(SEOHead, { props: { title: 'Page', tabTitle } });
		return {
			tab: head.match(/<title>([^<]*)<\/title>/)?.[1],
			openGraph: head.match(/<meta property="og:title" content="([^"]*)"/)?.[1],
			twitter: head.match(/<meta name="twitter:title" content="([^"]*)"/)?.[1]
		};
	};

	it('appends the brand to the page title in the tab only', () => {
		expect(titles()).toEqual({
			tab: `Page | ${LEGAL_CONFIG.brandName}`,
			openGraph: 'Page',
			twitter: 'Page'
		});
	});

	it('shows a custom tab title and keeps the page title in link previews', () => {
		expect(titles('Custom tab')).toEqual({
			tab: 'Custom tab',
			openGraph: 'Page',
			twitter: 'Page'
		});
	});
});

describe('SEOHead structured data', () => {
	it('renders one graph with the website and the legal organization on the homepage', () => {
		const { head } = render(SEOHead, {
			props: { title: 'Home', description: 'Home description', siteStructuredData: true }
		});
		const blocks = jsonLdBlocks(head);

		expect(blocks).toHaveLength(1);
		const graph = (blocks[0] as { '@graph': Array<Record<string, unknown>> })['@graph'];
		const byType = (type: string) => graph.find((node) => node['@type'] === type);
		// The fork's own legal and site config feed this render, so expectations derive from them.
		const site: SiteConfig = SITE_CONFIG;
		const { streetAddress, postalCode, addressLocality, addressCountry } = LEGAL_CONFIG.address;
		expect(byType('WebSite')).toMatchObject({
			publisher: { '@id': 'https://example.com/#organization' }
		});
		expect(byType('Organization')).toMatchObject({
			'@id': 'https://example.com/#organization',
			name: LEGAL_CONFIG.companyName || LEGAL_CONFIG.operatorName,
			description: site.structuredData.publisher?.description || 'Home description',
			contactPoint: { email: getLegalEmailAddress() },
			address: {
				'@type': 'PostalAddress',
				streetAddress,
				postalCode,
				addressLocality,
				addressCountry
			}
		});
	});
});

describe('SEOHead link-preview video', () => {
	const head = (video?: OgVideo) => render(SEOHead, { props: { title: 'Home', video } }).head;
	const meta = (html: string, property: string) =>
		[...html.matchAll(new RegExp(`<meta property="${property}" content="([^"]*)"`, 'g'))].map(
			([, content]) => content
		);

	it('advertises the video as an absolute MP4 URL next to the og:image fallback', () => {
		const html = head({ url: '/clip.mp4?v=1', type: 'video/mp4', width: 1200, height: 630 });
		expect(meta(html, 'og:video')).toEqual(['https://example.com/clip.mp4?v=1']);
		expect(meta(html, 'og:video:type')).toEqual(['video/mp4']);
		expect(meta(html, 'og:video:width')).toEqual(['1200']);
		expect(meta(html, 'og:video:height')).toEqual(['630']);
		expect(meta(html, 'og:image')).toHaveLength(1);
	});

	it('lets the video layout win in Discord, which reads the last of og:type and twitter:card', () => {
		const html = head({ url: '/clip.mp4?v=1', type: 'video/mp4', width: 1200, height: 630 });
		expect(meta(html, 'og:type')).toEqual(['video.other']);
		expect(html.indexOf('property="og:type"')).toBeGreaterThan(html.indexOf('name="twitter:card"'));
	});

	it('renders no video tags and a website type for a page without a video', () => {
		const html = head();
		expect(html).not.toContain('og:video');
		expect(meta(html, 'og:type')).toEqual(['website']);
	});
});
