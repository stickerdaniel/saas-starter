import { ConvexHttpClient } from 'convex/browser';
import { expect } from '@playwright/test';
import { api } from '@repo/backend/convex/_generated/api.js';
import { waitForAuthenticated } from './utils/auth';
import { resolveConvexUrl } from './utils/convex-url';
import { test } from './utils/test';
import { testSecret } from './utils/test-secret';

// Cheaper layers rejected because: convex-test has no page and jsdom has no subscriptions. Only a
// browser on a deployed backend shows whether the open page leaves the chat before its queries
// lose it, and whether the reply still being written brings the row back.
test('deleting the open chat leads to a new chat', async ({ page }) => {
	await page.goto('/en/app/ai-chat');
	await waitForAuthenticated(page);
	await page.waitForURL(/\/app\/ai-chat\?thread=/);
	const threadId = new URL(page.url()).searchParams.get('thread')!;

	const tokenResponse = await page.request.get('/api/auth/convex/token');
	expect(tokenResponse.ok()).toBe(true);
	const convex = new ConvexHttpClient(resolveConvexUrl()!);
	convex.setAuth((await tokenResponse.json()).token);
	await convex.mutation(api.tests.startScriptedReply, { secret: testSecret(), threadId });

	const conversation = page.getByRole('log');
	await expect(conversation).toContainText('Step 1.');
	const row = page.getByRole('listitem').filter({
		has: page.locator(`a[href$="thread=${threadId}"]`),
		hasNot: page.getByRole('listitem')
	});
	await row.getByRole('button', { name: 'Options for List the steps' }).click();
	await page.getByRole('menuitem', { name: 'Delete' }).click();
	await page
		.getByRole('alertdialog', { name: 'Delete this chat?' })
		.getByRole('button', { name: 'Delete chat' })
		.click();

	await expect(page).not.toHaveURL(new RegExp(threadId));
	await expect(page).toHaveURL(/\/app\/ai-chat\?thread=/);
	await expect(row).toBeHidden();
	await expect(page.getByRole('textbox')).toBeFocused();
	await expect(page.getByText('Step 1.')).toBeHidden();

	await page.goto(`/en/app/ai-chat?thread=${threadId}`);
	await waitForAuthenticated(page);
	await expect(page).not.toHaveURL(new RegExp(threadId));
	await expect(page).toHaveURL(/\/app\/ai-chat\?thread=/);
	await expect(page.getByRole('textbox')).toBeVisible();
	await expect(row).toBeHidden();
});
