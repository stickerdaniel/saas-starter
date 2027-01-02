import { expect } from '@playwright/test';
import { test } from './utils/test';

// Only a rendered page shows which layout stands around the error SvelteKit picked a page for.
test('a wrong address keeps the navigation of its area', async ({ page }) => {
	const inApp = await page.goto('/en/app/nope');
	expect(inApp?.status()).toBe(404);
	const main = page.getByRole('main');
	await expect(main.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
	await expect(main.getByRole('link', { name: 'Home', exact: true })).toHaveAttribute(
		'href',
		'/en/app'
	);
	await expect(page.getByRole('link', { name: 'Community Chat' })).toBeVisible();

	const inDocs = await page.goto('/en/docs/nope');
	expect(inDocs?.status()).toBe(404);
	await expect(main.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
	await expect(page.getByRole('link', { name: 'Introduction' })).toBeVisible();
});
