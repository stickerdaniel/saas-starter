import { ownTestEmail } from './utils/owned-test-data';
import { expect } from '@playwright/test';
import { test } from './utils/test';

/**
 * E2E tests for Admin Settings page - Notification Recipients
 *
 * Runs in chromium-serial, signed in as the worker's admin, because the
 * recipient list is global.
 */
test.describe('Admin Settings Page', () => {
	test.beforeEach(async ({ page }) => {
		// The localized route skips the language redirect. The recipients toolbar
		// renders only in the browser, so seeing it means its handlers are live.
		await page.goto('/en/admin/settings', { waitUntil: 'domcontentloaded' });
		await expect(page.getByTestId('admin-settings-search')).toBeVisible();
		await expect(page.getByTestId('add-email-button')).toBeVisible();
	});

	test('shows error for invalid email', async ({ page }) => {
		// Open add email dialog
		await page.getByTestId('add-email-button').click();

		// Wait for dialog to open
		await expect(page.getByTestId('add-email-input')).toBeVisible();

		// Fill in invalid email (missing @ symbol triggers validation error)
		const invalidEmail = 'not-an-email';
		await page.getByTestId('add-email-input').fill(invalidEmail);

		// Verify submit button is enabled (not empty)
		await expect(page.getByTestId('add-email-submit')).toBeEnabled();

		// Submit the form
		await page.getByTestId('add-email-submit').click();

		// Verify error message appears (client-side validation catches missing @)
		// The regex /^[^\s@]+@[^\s@]+\.[^\s@]+$/ requires @ symbol
		await expect(page.getByTestId('add-email-error')).toBeVisible({ timeout: 5000 });
	});

	test('shows error for duplicate email', async ({ page }) => {
		// Wait for table to load
		await expect.poll(async () => page.getByTestId('recipients-loading').count()).toBe(0);

		// First, add a custom email
		const testEmail = `test-dup-${Date.now()}@e2e.example.com`;
		ownTestEmail(testEmail);

		await page.getByTestId('add-email-button').click();
		await page.getByTestId('add-email-input').fill(testEmail);
		await page.getByTestId('add-email-submit').click();

		// Wait for email to appear in table
		await expect(page.getByTestId(`recipient-row-${testEmail}`)).toBeVisible({ timeout: 5000 });

		// Try to add the same email again
		await page.getByTestId('add-email-button').click();
		await page.getByTestId('add-email-input').fill(testEmail);
		await page.getByTestId('add-email-submit').click();

		// Verify error message appears for duplicate email
		await expect(page.getByTestId('add-email-error')).toBeVisible({ timeout: 5000 });

		// Close dialog
		await page.keyboard.press('Escape');

		// Cleanup: remove the test email
		await page.getByTestId(`delete-email-${testEmail}`).click();
		await page.getByTestId('confirm-dialog-confirm').click();
		await expect(page.getByTestId(`recipient-row-${testEmail}`)).not.toBeVisible({ timeout: 5000 });
	});

	test('filters recipients by type', async ({ page, workerAccounts }) => {
		await expect.poll(async () => page.getByTestId('recipients-loading').count()).toBe(0);

		const adminEmail = workerAccounts.admin.email;
		const [adminLocalPart, domain] = adminEmail.split('@');
		const customEmail = `${adminLocalPart}-custom-${Date.now()}@${domain}`;
		ownTestEmail(customEmail);
		await page.getByTestId('add-email-button').click();
		await page.getByTestId('add-email-input').fill(customEmail);
		await page.getByTestId('add-email-submit').click();
		await expect(page.getByTestId('add-email-input')).toBeHidden();

		await page.getByTestId('admin-settings-search').fill(adminLocalPart);
		const customRow = page.getByTestId(`recipient-row-${customEmail}`);
		await expect(customRow).toBeVisible();
		await expect(page.getByTestId(`recipient-row-${adminEmail}`)).toBeVisible();

		await page.getByTestId('admin-settings-type-filter-trigger').click();
		await page.getByTestId('admin-settings-type-filter-admin').click();
		await expect
			.poll(async () => {
				const rows = await page
					.locator('[data-testid^="recipient-row-"]')
					.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-testid')));
				return (
					rows.includes(`recipient-row-${adminEmail}`) &&
					!rows.includes(`recipient-row-${customEmail}`)
				);
			})
			.toBe(true);

		await page.getByTestId('admin-settings-filter-clear').click();
		await expect(customRow).toBeVisible();
	});

	test('toggles notification preference', async ({ page, workerAccounts }) => {
		const email = workerAccounts.admin.email;
		const openFiltered = () =>
			page.goto(`/en/admin/settings?${new URLSearchParams({ search: email })}`, {
				waitUntil: 'domcontentloaded'
			});
		await openFiltered();
		const toggle = page.getByTestId(`toggle-notifyNewSupportTickets-${email}`);
		await expect(toggle).toBeVisible();
		const initialChecked = await toggle.isChecked();
		const settled = (checked: boolean) =>
			page.getByText(`New ticket notifications ${checked ? 'enabled' : 'disabled'}`);

		await toggle.click();
		await expect(settled(!initialChecked)).toBeVisible();
		await openFiltered();
		await expect(toggle).toBeChecked({ checked: !initialChecked });

		await toggle.click();
		await expect(settled(initialChecked)).toBeVisible();
		await openFiltered();
		await expect(toggle).toBeChecked({ checked: initialChecked });
	});

	test('removes custom email recipient', async ({ page }) => {
		// Wait for table to load
		await expect.poll(async () => page.getByTestId('recipients-loading').count()).toBe(0);

		// First, add a custom email to remove
		const testEmail = `test-remove-${Date.now()}@e2e.example.com`;
		ownTestEmail(testEmail);

		await page.getByTestId('add-email-button').click();
		await page.getByTestId('add-email-input').fill(testEmail);
		await page.getByTestId('add-email-submit').click();
		await expect(page.getByTestId('add-email-input')).not.toBeVisible({ timeout: 5000 });

		// Wait for email to appear
		await expect(page.getByTestId(`recipient-row-${testEmail}`)).toBeVisible({ timeout: 5000 });

		// Click delete button
		await page.getByTestId(`delete-email-${testEmail}`).click();

		// Confirm deletion in dialog - use specific testid
		await page.getByTestId('confirm-dialog-confirm').click();

		// Wait for removal
		await expect(page.getByTestId(`recipient-row-${testEmail}`)).not.toBeVisible({
			timeout: 5000
		});
	});
});
