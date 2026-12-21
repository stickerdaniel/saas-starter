// Cheaper layers rejected because: only a deployed backend proves that the closing action
// reaches the live users subscription without a reload, and that the closed account's next
// password sign-in in a real browser shows the closure message instead of the generic failure.
import { expect } from '@playwright/test';
import { guardClientErrors, test } from './utils/test';
import { createTestAccount, submitSignInForm } from './utils/auth';
import { ownTestEmail } from './utils/owned-test-data';
import { resolveSiteUrl } from './utils/site-url';
import { getPreviewBypass } from './utils/preview-bypass';

test('an admin closes an account from the users list @cloudflare', async ({ page, browser }) => {
	test.skip(process.env.E2E_AUTUMN === 'offline', 'Autumn rejects the billing key of this stage');
	test.setTimeout(120000);
	const account = {
		email: `closure-${Date.now()}@e2e.example.com`,
		password: 'TestPassword123!',
		name: 'Closure Target'
	};
	ownTestEmail(account.email, 'userEmails');
	await createTestAccount(account);

	await page.goto(`/en/admin/users?search=${encodeURIComponent(account.email)}`);
	const row = page.locator('tr').filter({ hasText: account.email });
	await row.getByTestId('admin-users-row-actions').click();
	await page.getByTestId('admin-users-action-close-account').click();
	await page.getByTestId('admin-account-dialog-confirm').click();

	await expect(row.getByTestId('admin-users-status-badge')).toHaveText('Closed');
	await row.getByTestId('admin-users-row-actions').click();
	const reopen = page.getByTestId('admin-users-action-reopen-account');
	await expect(reopen).toHaveAttribute('data-disabled');
	await expect(page.getByTestId('admin-users-reopen-available-at')).toContainText('Available at');

	const visitor = await guardClientErrors(
		await browser.newContext({
			baseURL: resolveSiteUrl(),
			storageState: { cookies: [], origins: [] },
			extraHTTPHeaders: getPreviewBypass().headers
		})
	);
	try {
		const signIn = await visitor.newPage();
		await signIn.goto('/en/signin', { waitUntil: 'commit' });
		await submitSignInForm(signIn, account.email, account.password);
		await expect(signIn.getByTestId('auth-error').first()).toHaveText(
			'This account is closed. Contact support to reopen it.'
		);
	} finally {
		await visitor.close();
	}
});
