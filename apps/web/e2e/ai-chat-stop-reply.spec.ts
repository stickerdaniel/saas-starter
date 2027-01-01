import { ConvexHttpClient } from 'convex/browser';
import { expect } from '@playwright/test';
import { api } from '@repo/backend/convex/_generated/api.js';
import { waitForAuthenticated } from './utils/auth';
import { resolveConvexUrl } from './utils/convex-url';
import { test } from './utils/test';
import { testSecret } from './utils/test-secret';

// Cheaper layers rejected because: convex-test runs the stop and the reply in one process, and
// jsdom renders a fixed message list. Only a deployed backend runs the stop beside a reply that
// is still being written, and only a page on its subscription shows the handover from the live
// stream to the saved row, where the text could vanish or keep growing.
test('stopping a running reply keeps what it wrote', async ({ page }) => {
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
	const stop = page.getByRole('button', { name: 'Stop', exact: true });
	const copy = page.getByRole('button', { name: 'Copy', exact: true });
	await expect(conversation).toContainText('Step 3.');
	await expect(copy).toBeHidden();

	await stop.click();
	await expect(stop).toBeHidden();
	await expect(copy).toBeVisible();
	const kept = await conversation.innerText();
	expect(kept).toContain('Step 3.');
	expect(kept).not.toContain('All steps done.');

	await page.reload();
	await expect(copy).toBeVisible();
	expect(await conversation.innerText()).toBe(kept);
});
