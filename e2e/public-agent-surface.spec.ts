import { expect } from '@playwright/test';
import { test } from './utils/test';

const isCloudflarePreview =
	(process.env.PLAYWRIGHT_BASE_URL ?? process.env.BASE_URL ?? '').includes('workers.dev') ||
	process.env.E2E_TARGET === 'cf';

// The HTML and markdown variants of a marketing page share one URL and differ only by
// Accept, so requests here deliberately reuse the same URL: a cache that kept either
// variant for the other would show up as the wrong representation.
test.describe('public agent surface', () => {
	test('page navigation to the localized marketing home returns HTML', async ({ page }) => {
		const response = await page.goto('/en');

		expect(response).not.toBeNull();
		expect(response?.status()).toBe(200);
		expect(response?.headers()['content-type']).toContain('text/html');
		await expect(page).toHaveURL(/\/en(\?|$)/);
	});

	test('generic GET requests to marketing pages do not return 406', async ({ request }) => {
		const response = await request.get('/en');

		expect(response.status()).toBe(200);
		expect(response.headers()['content-type']).toContain('text/html');
		expect(new URL(response.url()).pathname).toBe('/en');
		expect(await response.text()).not.toContain('Not Acceptable');
	});

	test('marketing pages negotiate HTML and markdown at the same URL in either order', async ({
		request
	}) => {
		const orders = [
			['text/html', 'text/markdown', 'text/html'],
			['text/markdown', 'text/html', 'text/markdown'],
			['text/html', 'text/markdown, text/html, */*', 'text/html']
		];
		for (const path of ['/en', '/en/pricing', '/en/about', '/en/contact']) {
			for (const order of orders) {
				for (const accept of order) {
					const label = `${path} ${order.join(' -> ')}: ${accept}`;
					const response = await request.get(path, { headers: { Accept: accept } });
					const body = await response.text();

					expect(response.status(), label).toBe(200);
					expect(response.headers()['vary'], label).toContain('Accept');
					if (accept.startsWith('text/markdown')) {
						expect(response.headers()['content-type'], label).toContain(
							'text/markdown; charset=utf-8'
						);
						expect(body, label).toContain('content_type: "marketing-page"');
					} else {
						expect(response.headers()['content-type'], label).toContain('text/html');
						expect(body, label).not.toContain('content_type: "marketing-page"');
					}
				}
			}
		}
	});

	// Agents look for company pages at fixed, unprefixed paths; the locale redirect must land
	// on the page itself in both representations, not on a 404 or the homepage.
	// Cheaper layers rejected because: the 307 and the negotiated response after it come from
	// the deployed hooks and adapter, which unit tests call only one function at a time.
	test('unprefixed About and Contact paths reach their localized pages', async ({ request }) => {
		const pages = [
			{ path: '/about', heading: '# About' },
			{ path: '/contact', heading: '# Contact' }
		];
		for (const { path, heading } of pages) {
			const html = await request.get(path, {
				headers: { Accept: 'text/html', 'Accept-Language': 'en' }
			});
			expect(html.status(), path).toBe(200);
			expect(new URL(html.url()).pathname, path).toBe(`/en${path}`);
			expect(html.headers()['content-type'], path).toContain('text/html');

			const markdown = await request.get(path, {
				headers: { Accept: 'text/markdown', 'Accept-Language': 'en' }
			});
			expect(markdown.status(), path).toBe(200);
			expect(new URL(markdown.url()).pathname, path).toBe(`/en${path}`);
			expect(await markdown.text(), path).toContain(heading);
		}
	});

	// Fetch tools that ask for any type reach Markdown only through these addresses.
	// Cheaper layers rejected because: whether the adapter routes a `.md` path to the hooks
	// instead of its static files or a 404 shows only on the deployed Worker.
	test('Markdown addresses answer a generic request with Markdown', async ({ request }) => {
		const bodies = new Map<string, string>();
		for (const path of ['/en/index.md', '/en/pricing.md']) {
			const response = await request.get(path);
			expect(response.status(), path).toBe(200);
			expect(response.headers()['content-type'], path).toContain('text/markdown; charset=utf-8');
			bodies.set(path, await response.text());
		}

		const negotiated = await request.get('/en/pricing', { headers: { Accept: 'text/markdown' } });
		expect(bodies.get('/en/pricing.md')).toBe(await negotiated.text());

		expect((await request.get('/en/missing.md')).status()).toBe(404);
	});

	test('root discovery files are reachable without redirects', async ({ request }) => {
		const expectations = [
			{ path: '/llms.txt', contentType: 'text/plain; charset=utf-8' },
			{ path: '/robots.txt', contentType: 'text/plain; charset=utf-8' },
			{ path: '/sitemap.xml', contentType: 'application/xml; charset=utf-8' }
		];

		for (const { path, contentType } of expectations) {
			const response = await request.get(path);

			expect(response.status(), path).toBe(200);
			expect(new URL(response.url()).pathname, path).toBe(path);
			expect(response.headers()['content-type'], path).toContain(contentType);
		}
	});

	test('marketing HTML revalidates, markdown variant stays private', async ({ request }) => {
		test.skip(!isCloudflarePreview, 'the cache policy is asserted against the deployed Worker');
		const html = await request.get('/en/privacy', {
			headers: { Accept: 'text/html' }
		});
		expect(html.status()).toBe(200);
		// public, no-cache: shells must never outlive their deploy's chunk set,
		// and staying non-edge-cacheable keeps a fixed zone Browser Cache TTL
		// from rewriting the browser-facing max-age back up, which let stale
		// shells 404 their chunk imports on client navigation after a deploy.
		expect(html.headers()['cache-control']).toContain('public');
		expect(html.headers()['cache-control']).toContain('no-cache');
		expect(html.headers()['cache-control']).not.toContain('s-maxage');

		const md = await request.get('/en/privacy', {
			headers: { Accept: 'text/markdown' }
		});
		expect(md.status()).toBe(200);
		expect(md.headers()['content-type']).toContain('text/markdown');
		expect(md.headers()['cache-control']).toContain('private');
	});
});
