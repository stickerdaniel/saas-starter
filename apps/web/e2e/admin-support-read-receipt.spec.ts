import { expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { guardClientErrors, test } from './utils/test';
import 'varlock/auto-load';
import { ConvexHttpClient } from 'convex/browser';
import { api } from '@repo/backend/convex/_generated/api.js';
import { resolveConvexUrl } from './utils/convex-url';
import { getPreviewBypass } from './utils/preview-bypass';
import { resolveSiteUrl } from './utils/site-url';
import { getRepositoryUrl } from '@repo/product-config/src/config/site.ts';
import { ownAnonymousSupportOwner, ownSupportThreads } from './utils/owned-test-data';

const convexUrl = resolveConvexUrl();
const siteUrl = resolveSiteUrl();
const testSecret = process.env.AUTH_E2E_TEST_SECRET!;
const bypass = getPreviewBypass();

test('shows an unread support reply and reports when the customer opens it', async ({
	page: adminPage,
	browser
}) => {
	const anonymousUserId = `anon_${crypto.randomUUID()}`;
	ownAnonymousSupportOwner(anonymousUserId);
	const client = new ConvexHttpClient(convexUrl);
	const { threadId, threadIds, reply } = await client.mutation(
		api.tests.createUnreadAnonymousSupportReply,
		{
			secret: testSecret,
			anonymousUserId,
			newerThreadCount: 20
		}
	);
	ownSupportThreads(threadIds);
	// The badge stays mounted at zero so its closing transition can play, so
	// "no unread reply" is now a question about what is shown, not what exists.
	const shownIndicators = (scope: Page | Locator) =>
		scope.getByTestId('support-unread-indicator').filter({ visible: true });

	let userContext: BrowserContext | undefined;
	try {
		// The project signs every context in as the admin unless it names a session,
		// and only a visitor session claims the seeded legacy ticket.
		userContext = await guardClientErrors(
			await browser.newContext({
				baseURL: siteUrl,
				storageState: { cookies: [], origins: [] },
				extraHTTPHeaders: bypass.headers
			})
		);
		const userPage = await userContext.newPage();

		await adminPage.goto(`/admin/support?thread=${threadId}`);
		await expect(adminPage.getByTestId('support-user-read-status')).toHaveText('Not read yet');

		await userPage.addInitScript((id) => {
			localStorage.setItem('supportUserId', JSON.stringify(id));
		}, anonymousUserId);
		await userPage.goto('/');

		const launcher = userPage.getByRole('button', {
			name: 'Open feedback, 1 unread support message'
		});
		await expect(launcher).toBeVisible();
		await expect(launcher.getByTestId('support-unread-indicator')).toBeVisible();
		await launcher.click();

		const closeLauncher = userPage.getByRole('button', { name: 'Close feedback' });
		const unreadThread = userPage.getByRole('button', { name: new RegExp(reply) });
		const showOlder = userPage.getByRole('button', { name: 'Show older conversations' });
		async function revealUnreadThread() {
			await showOlder.click();
			await expect(unreadThread.getByTestId('support-unread-indicator')).toBeVisible();
		}

		await expect(shownIndicators(closeLauncher)).toHaveCount(0);
		await expect(unreadThread).toHaveCount(0);
		await revealUnreadThread();

		await closeLauncher.click();
		await expect(launcher.getByTestId('support-unread-indicator')).toBeVisible();
		await expect(adminPage.getByTestId('support-user-read-status')).toHaveText('Not read yet');

		await launcher.click();
		await revealUnreadThread();
		await unreadThread.click();
		await expect(shownIndicators(userPage)).toHaveCount(0);

		await expect(adminPage.getByTestId('support-user-read-status')).toContainText('Read ');
	} finally {
		// A timed-out attempt can make close() throw; the threads must still go, or
		// the next attempt counts this one's unread reply too.
		try {
			await userContext?.close();
		} finally {
			await client.mutation(api.tests.cleanupAnonymousSupportThreads, {
				secret: testSecret,
				threadIds
			});
		}
	}
});

// The footer reads the build from the message-route query inside the rendered
// message list, and only a browser grants and reads a real clipboard.
test('a message shows the build it was sent from and copies its commit link', async ({ page }) => {
	test.setTimeout(120_000);
	const client = new ConvexHttpClient(convexUrl);
	const build = '3c9d53c781b67138ebb598d7d2249f10f3af61ec';
	const anonymousUserId = `anon_${crypto.randomUUID()}`;
	ownAnonymousSupportOwner(anonymousUserId);
	const ticket = await client.mutation(api.tests.createUnreadAnonymousSupportReply, {
		secret: testSecret,
		anonymousUserId,
		messageAppVersion: build
	});
	ownSupportThreads(ticket.threadIds);
	try {
		await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], {
			origin: new URL(siteUrl).origin
		});
		await page.goto(`/en/admin/support?thread=${ticket.threadId}`);
		const shown = page.getByTestId('admin-support-message-build');
		// The build shows without a route: the message carries none past the thread's own.
		await expect(shown).toHaveText(/3c9d53c/, { timeout: 30000 });
		await expect(page.getByText(/Sent from/)).toHaveCount(0);
		await shown.click();
		await expect
			.poll(() => page.evaluate(() => navigator.clipboard.readText()))
			.toBe(`${getRepositoryUrl()}/commit/${build}`);

		// The tooltip stays open while the pointer moves onto the full SHA, and
		// closes once the pointer leaves both.
		const tooltip = page.locator('[data-slot="tooltip-content"]');
		await expect(tooltip).toContainText(build);
		const box = (await tooltip.boundingBox())!;
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
		// A tooltip that closes on leaving the trigger is gone well within this.
		await page.waitForTimeout(500);
		await expect(tooltip).toContainText(build);
		await page.mouse.move(1, 1, { steps: 8 });
		await expect(tooltip).toBeHidden();
	} finally {
		await client.mutation(api.tests.cleanupAnonymousSupportThreads, {
			secret: testSecret,
			threadIds: ticket.threadIds
		});
	}
});
