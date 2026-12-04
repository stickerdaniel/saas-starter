import { expect } from '@playwright/test';
import { test } from './utils/test';
import { expectTableQueryParams } from './utils/convex-table-url-assertions';

// Cheaper layers rejected because: only the deployed backend issues the native
// adapter cursor of the unfiltered users list, and only a browser reloads it
// from the URL. The unfiltered list is shared, so this spec is in serialSpecs.
test('reopening the unfiltered users page+cursor URL restores the same page', async ({ page }) => {
	const emails = page.getByTestId('admin-users-email-cell');
	const indicator = page.getByTestId('admin-users-page-indicator');
	await page.goto('/en/admin/users?page_size=1');
	await expect(emails).toHaveCount(1, { timeout: 10000 });
	const firstPageEmail = (await emails.textContent())?.trim();
	expect(firstPageEmail).toBeTruthy();

	await page.getByTestId('admin-users-pagination-next').click();
	await expect(indicator).toHaveText(/Page 2 of \d+/);
	await expect(emails).not.toHaveText(firstPageEmail!);
	await expectTableQueryParams(page, { page: '2', cursor: /^(?!1$).+$/ });
	const secondPageEmail = (await emails.textContent())?.trim();
	expect(secondPageEmail).toBeTruthy();

	await page.goto(page.url());
	await expect(indicator).toHaveText(/Page 2 of \d+/);
	await expect(emails).toHaveText(secondPageEmail!, { timeout: 10000 });
});
