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

	test('the localized home links an MP4 preview video served with byte ranges', async ({
		request
	}) => {
		const html = await (await request.get('/en', { headers: { Accept: 'text/html' } })).text();
		const meta = (property: string) =>
			html.match(new RegExp(`<meta property="${property}" content="([^"]+)"`))?.[1];

		const videoUrl = meta('og:video');
		expect(videoUrl).toMatch(/^https?:\/\/[^/]+\/og-video\.mp4\?v=[0-9a-f]{8}$/);
		expect(meta('og:video:type')).toBe('video/mp4');
		expect(meta('og:image')).toBeTruthy();

		// The tag may name the production origin, so the asset is read from the tested deployment.
		const { pathname, search } = new URL(videoUrl!);
		const video = await request.get(pathname + search);
		expect(video.status()).toBe(200);
		expect(video.headers()['content-type']).toBe('video/mp4');
		const bytes = await video.body();
		expect(bytes.subarray(4, 8).toString('latin1')).toBe('ftyp');

		// Apple's link previews probe with this range and drop the video on a 200.
		const probe = await request.get(pathname + search, { headers: { Range: 'bytes=0-1' } });
		expect(probe.status()).toBe(206);
		expect(probe.headers()['content-range']).toBe(`bytes 0-1/${bytes.length}`);
		expect((await probe.body()).length).toBe(2);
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

	// Agents find the MCP server from the site itself: the server card names the endpoint,
	// whose challenge names metadata for that same endpoint. The app origin serves /mcp and
	// its metadata only while it is the endpoint.
	// Cheaper layers rejected because: the card, the metadata and the 401 come through the
	// deployed adapter from the deployment's own backend, whose MCP_PUBLIC_ORIGIN decides
	// where the resource lives.
	test('the MCP server is discoverable from the site origin', async ({ request, baseURL }) => {
		const origin = new URL(baseURL!).origin;
		const card = await request.get('/.well-known/mcp/server-card.json');
		expect(card.status()).toBe(200);
		const { remotes } = (await card.json()) as { remotes: Array<{ type: string; url: string }> };
		expect(remotes).toHaveLength(1);
		expect(remotes[0]!.type).toBe('streamable-http');
		const endpoint = new URL(remotes[0]!.url);
		expect(endpoint.pathname).toBe('/mcp');

		const call = await request.post(endpoint.href, {
			headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
			data: { jsonrpc: '2.0', id: 1, method: 'server/discover' }
		});
		expect(call.status()).toBe(401);
		const metadataUrl = /resource_metadata="([^"]+)"/.exec(
			call.headers()['www-authenticate'] ?? ''
		);
		expect(metadataUrl).not.toBeNull();
		const named = await request.get(metadataUrl![1]!);
		expect(await named.json()).toMatchObject({ resource: endpoint.href });

		const here = endpoint.origin === origin;
		const metadata = await request.get('/.well-known/oauth-protected-resource/mcp');
		expect(metadata.status()).toBe(here ? 200 : 404);
		const appCall = await request.post('/mcp', {
			headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
			data: { jsonrpc: '2.0', id: 1, method: 'server/discover' }
		});
		expect(appCall.status()).toBe(here ? 401 : 404);

		const llms = await (await request.get('/llms.txt')).text();
		expect(llms).toContain(`(${origin}/.well-known/mcp/server-card.json)`);
	});

	test('the home page links the docs exactly when they are published', async ({ request }) => {
		const docs = await request.get('/en/docs', { headers: { Accept: 'text/html' } });
		const html = await (await request.get('/en', { headers: { Accept: 'text/html' } })).text();
		const docsLink = /<a [^>]*href="[^"]*\/en\/docs"/;
		if (docs.status() === 200) expect(html).toMatch(docsLink);
		else expect(html).not.toMatch(docsLink);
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
