import { expect, type Page } from '@playwright/test';
import { ConvexHttpClient } from 'convex/browser';
import { api } from '@repo/backend/convex/_generated/api.js';
import { createTestAccount, signInAsTestUser, waitForAuthenticated } from './utils/auth';
import { resolveConvexUrl } from './utils/convex-url';
import { ownTestEmail } from './utils/owned-test-data';
import { test as base } from './utils/test';

const PHONE =
	'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1';

const test = base.extend<{ phone: Page; computer: Page }>({
	phone: async ({ browser }, use) => {
		const context = await browser.newContext({
			userAgent: PHONE,
			storageState: { cookies: [], origins: [] }
		});
		await use(await context.newPage());
		await context.close();
	},
	computer: async ({ page, phone }, use) => {
		const secret = process.env.AUTH_E2E_TEST_SECRET;
		const convexUrl = resolveConvexUrl();
		if (!secret || !convexUrl) throw new Error('The isolated E2E backend must be ready');
		const client = new ConvexHttpClient(convexUrl);
		const user = {
			email: `devices-${crypto.randomUUID()}@e2e.example.com`,
			password: 'TestPassword123!',
			name: 'E2E Devices User'
		};
		ownTestEmail(user.email, 'userEmails');
		try {
			await createTestAccount(user);
			await signInAsTestUser(phone, user);
			await signInAsTestUser(page, user);
			await use(page);
			await page.goto('about:blank');
		} finally {
			await client.action(api.tests.deleteTestUser, { email: user.email, secret });
		}
	}
});

test.use({ storageState: { cookies: [], origins: [] } });

// Cheaper layers rejected because: only the running app shows that the browser's
// name reaches the session and that the page open in the other browser leads to sign-in when
// somebody returns to it.
test('a member signs out a phone from the computer', async ({ computer, phone }) => {
	const session = async (page: Page) =>
		(await page.request.get('/api/auth/get-session')).json() as Promise<object | null>;
	await phone.goto('/en/app/settings');
	await waitForAuthenticated(phone);

	await computer.goto('/en/app/settings?tab=security');
	await waitForAuthenticated(computer);
	const row = computer.locator('[data-slot="item"]', { hasText: 'Safari on iPhone' });
	await expect(row).toContainText('Last used today');
	await row.getByRole('button', { name: 'Sign out Safari on iPhone' }).click();
	await expect(row).toContainText('Signed out just now');

	await phone.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
	await expect(phone).toHaveURL('/en/signin?redirectTo=%2Fen%2Fapp%2Fsettings');
	expect(await session(phone)).toBeNull();
	expect(await session(computer)).not.toBeNull();
});
