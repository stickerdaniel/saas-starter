import { expect } from '@playwright/test';
import { test } from './utils/test';

test.describe('private route noindex and robots.txt', () => {
	test('signin SSR HTML is noindex with no canonical or hreflang', async ({ request }) => {
		const response = await request.get('/signin');

		expect(response.status()).toBe(200);
		const html = await response.text();

		// Crawler-visible noindex directive must be in the SSR markup.
		expect(html).toContain('name="robots"');
		expect(html).toContain('noindex');

		// Private routes must not advertise canonical/hreflang to crawlers.
		expect(html).not.toContain('rel="canonical"');
		expect(html).not.toContain('hreflang="x-default"');
	});

	test('an unknown address answers 404 inside the site frame, noindex', async ({ page }) => {
		const response = await page.goto('/de/gibt-es-nicht');

		expect(response?.status()).toBe(404);
		await expect(page).toHaveTitle(/^Seite nicht gefunden \| /);
		await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
		await expect(page.getByRole('banner').getByRole('link').first()).toBeVisible();
		await expect(page.getByRole('contentinfo').getByRole('link').first()).toBeVisible();

		const main = page.getByRole('main');
		await expect(main).toHaveCount(1);
		await expect(
			main.getByRole('heading', { level: 1, name: 'Seite nicht gefunden' })
		).toBeVisible();
		await expect(main.getByRole('link', { name: 'Startseite', exact: true })).toHaveAttribute(
			'href',
			/^\/de\/?$/
		);
	});

	test('robots.txt allows app/admin and only disallows /api/', async ({ request }) => {
		const response = await request.get('/robots.txt');

		expect(response.status()).toBe(200);
		const body = await response.text();

		expect(body).toContain('Disallow: /api/');
		expect(body).not.toContain('Disallow: /en/app');
		expect(body).not.toContain('Disallow: /en/admin');
	});

	test('marketing page keeps canonical and is not noindex', async ({ request }) => {
		const response = await request.get('/en/privacy');

		expect(response.status()).toBe(200);
		const html = await response.text();

		expect(html).toContain('rel="canonical"');
		expect(html).not.toContain('name="robots"');

		// Exactly one canonical: guards against the removed duplicate global SEOHead.
		const canonicalCount = (html.match(/rel="canonical"/g) ?? []).length;
		expect(canonicalCount).toBe(1);
	});
});
