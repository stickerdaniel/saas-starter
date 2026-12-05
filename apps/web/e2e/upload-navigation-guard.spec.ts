import { ConvexHttpClient } from 'convex/browser';
import { expect, type Page, type Route } from '@playwright/test';
import { test } from './utils/test';
import { api } from '@repo/backend/convex/_generated/api.js';
import { waitForAuthenticated } from './utils/auth';
import { servedByDevServer } from './utils/dev-server';
import { resolveConvexUrl } from './utils/convex-url';
import type { TestAccount } from './utils/types';

/**
 * A file that is still transferring dies with the page, and dies quietly: the
 * progress bar disappears and the user assumes the file arrived. These assert
 * that leaving is announced, and the far more important converse, that an
 * ordinary departure is not.
 */

const NOTES = 'Navigation guard regression notes.\n';

/** The AI chat upload route, served by the Convex site URL rather than by a route in this repo. */
const STORAGE_UPLOAD = /\/uploads\/aiChat\?/;

/**
 * Hold the storage POST open so the upload stays in flight for the whole test.
 * The routes are never fulfilled; Playwright drops them when the page goes away.
 */
async function stallUpload(page: Page): Promise<void> {
	await page.route(STORAGE_UPLOAD, (_route: Route) => {
		// Deliberately unanswered: an upload that neither finishes nor fails.
	});
}

/** The attempt's progress bar; the storage POST confirms the transfer is active. */
function uploadInFlight(page: Page) {
	return page.getByTestId('attachment-chip').first().getByRole('progressbar');
}

async function attachNotes(page: Page, user: TestAccount, name: string): Promise<void> {
	// Each upload case owns its budget instead of depending on earlier activity of the worker's user.
	const secret = process.env.AUTH_E2E_TEST_SECRET;
	if (!secret) throw new Error('AUTH_E2E_TEST_SECRET is required in .env.test');
	const convex = new ConvexHttpClient(resolveConvexUrl()!);
	await convex.mutation(api.tests.resetAiChatFileUploadLimit, { secret, email: user.email });
	await page
		.locator('input[type="file"]')
		.first()
		.setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(NOTES, 'utf8') });
}

/**
 * Whether the page would make the browser ask before unloading.
 *
 * A synthetic beforeunload runs the same listener chain a reload does, and
 * whether it ends up prevented is exactly what decides if the browser prompts.
 * Watching for a real dialog via page.close({ runBeforeUnload: true }) looks
 * more faithful but proves nothing: Chromium raises one for the mere presence
 * of a listener, and SvelteKit always registers one, so that assertion holds
 * even with the guard removed.
 */
async function wouldPromptOnUnload(page: Page): Promise<boolean> {
	return page.evaluate(() => {
		const event = new Event('beforeunload', { cancelable: true });
		window.dispatchEvent(event);
		return event.defaultPrevented;
	});
}

/**
 * The Convex client raises its own unload warning while one of its requests is
 * outstanding (`unsavedChangesWarning`, on by default). Once the upload POST
 * goes out, this pause covers the client's own bookkeeping, so what the
 * assertion sees afterwards is this guard and nothing else. Measured with the
 * guard removed: the page stops preventing unload about a second after the POST
 * is issued, leaving the rest of the transfer unprotected. That gap is the
 * reason this feature exists.
 */
const CONVEX_UNLOAD_WARNING_SETTLE_MS = 2000;

/**
 * Serve a newer build at the version endpoint, then report a Convex server
 * error nobody handled, which makes the layout check the version at once
 * instead of after the five-minute poll.
 */
async function announceDeploy(page: Page): Promise<void> {
	await page.route('**/_app/version.json', (route) =>
		route.fulfill({ json: { version: 'next-deploy' }, headers: { 'cache-control': 'no-store' } })
	);
	await page.evaluate(() =>
		window.dispatchEvent(
			Object.assign(new Event('unhandledrejection'), {
				reason: new Error(
					'[CONVEX Q(support/readState:unreadAdminReplyCount)] [Request ID: e2e] Server Error'
				)
			})
		)
	);
}

function reloadNotice(page: Page) {
	return page.locator('[data-sonner-toast]').filter({ hasText: /new version is available/i });
}

test.describe('Upload navigation guard', () => {
	test.beforeEach(async ({ page }) => {
		await page.goto('/app/ai-chat');
		await waitForAuthenticated(page);
		await page.waitForURL(/\/app\/ai-chat\?thread=/, { timeout: 15000 });
		await expect(page.locator('textarea')).toBeVisible({ timeout: 10000 });
	});

	test('leaving the page is announced while a file is transferring', async ({
		page,
		workerAccounts
	}) => {
		const storagePost = page.waitForRequest(STORAGE_UPLOAD);
		await stallUpload(page);

		await attachNotes(page, workerAccounts.user, 'in-flight.txt');
		await expect(uploadInFlight(page)).toBeVisible({ timeout: 15000 });
		await storagePost;
		await page.waitForTimeout(CONVEX_UNLOAD_WARNING_SETTLE_MS);

		expect(await wouldPromptOnUnload(page)).toBe(true);
	});

	test('leaving is not announced when nothing is transferring', async ({ page }) => {
		// The guard that matters. One that prompts on every departure would be
		// worse than none: users learn to click through it.
		await page.locator('textarea').fill('No attachment here');

		// Polled rather than asserted once, because the page may still be settling
		// the warm-thread mutation it opened on arrival.
		await expect.poll(() => wouldPromptOnUnload(page), { timeout: 15000 }).toBe(false);
	});

	test('the announcement stops once the transfer settles', async ({ page, workerAccounts }) => {
		// A stale claim is the quiet failure mode: the prompt outlives the upload
		// and the app nags for the rest of the session.
		let failNext = true;
		await page.route(STORAGE_UPLOAD, async (route: Route) => {
			if (failNext) {
				failNext = false;
				await route.abort('connectionfailed');
				return;
			}
			await route.continue();
		});

		await attachNotes(page, workerAccounts.user, 'settled.txt');
		await expect(page.locator('[data-upload-failed]')).toBeVisible({ timeout: 20000 });

		await expect.poll(() => wouldPromptOnUnload(page), { timeout: 15000 }).toBe(false);
	});

	test('moving to another page is stopped and explained', async ({ page, workerAccounts }) => {
		// The progress bar is painted when the attempt starts, before the storage
		// POST. The worker's tests share one user's ten-per-hour upload grant, so this
		// attempt can be refused: the bar flashes, the guard releases, and the
		// click leaves. The stall only holds the POST, so click once that request
		// is out and the budget has been given back.
		const storagePost = page.waitForRequest(STORAGE_UPLOAD);
		await stallUpload(page);
		await attachNotes(page, workerAccounts.user, 'in-flight.txt');
		await storagePost;
		await expect(uploadInFlight(page)).toBeVisible({ timeout: 15000 });

		const urlBeforeClick = page.url();
		await page.getByTestId('sidebar-nav-community-chat').click();

		const notice = page.locator('[data-sonner-toast]').filter({
			hasText: /upload still in progress/i
		});
		await expect(notice).toBeVisible({ timeout: 10000 });
		expect(page.url()).toBe(urlBeforeClick);
	});

	// Cheaper layers rejected because: the version poll, the Convex unload warning,
	// the browser's leave check, Vite's preload error and the reload itself only
	// meet in a built app in a real browser.
	test.describe('when a new deploy is detected in an idle tab', () => {
		test.beforeEach(async ({ page }) => {
			test.skip(await servedByDevServer(page), 'The dev server never reports a new version');
		});

		test('the reload notice appears and the transfer keeps running', async ({
			page,
			workerAccounts
		}) => {
			const storagePost = page.waitForRequest(STORAGE_UPLOAD);
			await stallUpload(page);
			await attachNotes(page, workerAccounts.user, 'in-flight.txt');
			await storagePost;
			await expect(uploadInFlight(page)).toBeVisible({ timeout: 15000 });

			await announceDeploy(page);

			await expect(reloadNotice(page)).toBeVisible({ timeout: 10000 });
			await page.waitForTimeout(CONVEX_UNLOAD_WARNING_SETTLE_MS);
			expect(await wouldPromptOnUnload(page)).toBe(true);
			await expect(uploadInFlight(page)).toBeVisible();
		});

		test('the draft survives the reload', async ({ page }) => {
			const draft = 'Draft written before the deploy';
			await page.locator('textarea').fill(draft);
			const threadUrl = page.url();

			await announceDeploy(page);
			const reloaded = page.waitForEvent('load');
			await reloadNotice(page).getByRole('button', { name: 'Reload' }).click();
			await reloaded;
			await waitForAuthenticated(page);

			expect(page.url()).toBe(threadUrl);
			await expect(page.locator('textarea')).toHaveValue(draft, { timeout: 10000 });
		});

		test('a chunk missing after the deploy leaves the page to the reload offer', async ({
			page
		}) => {
			await page.addInitScript(() => {
				window.requestIdleCallback = () => 0;
			});
			await page.reload();
			await waitForAuthenticated(page);
			await expect(page.locator('textarea')).toBeVisible({ timeout: 10000 });
			await page.route('**/*', (route) =>
				route.request().resourceType() === 'script' ? route.abort('failed') : route.fallback()
			);
			await page.evaluate(() => {
				(window as Window & { __reloadSentinel?: boolean }).__reloadSentinel = true;
			});

			await announceDeploy(page);

			await expect(page.getByTestId('toast-fallback')).toContainText(/new version is available/i, {
				timeout: 10000
			});
			expect(await page.evaluate(() => sessionStorage.getItem('sk:preload-reloaded'))).toBeNull();
			expect(
				await page.evaluate(
					() => (window as Window & { __reloadSentinel?: boolean }).__reloadSentinel
				)
			).toBe(true);
		});
	});

	test.describe('when a chunk fails to load', () => {
		test('the page stays while a file is transferring', async ({ page, workerAccounts }) => {
			test.skip(
				await servedByDevServer(page),
				'Vite fires vite:preloadError only from the preload helper of a build'
			);
			await page.addInitScript(() => {
				window.requestIdleCallback = () => 0;
			});
			await page.reload();
			await waitForAuthenticated(page);
			await expect(page.locator('textarea')).toBeVisible({ timeout: 10000 });
			const storagePost = page.waitForRequest(STORAGE_UPLOAD);
			await stallUpload(page);
			await attachNotes(page, workerAccounts.user, 'in-flight.txt');
			await storagePost;
			await expect(uploadInFlight(page)).toBeVisible({ timeout: 15000 });

			await page.route('**/*', (route) =>
				route.request().resourceType() === 'script' ? route.abort('failed') : route.fallback()
			);
			await page.evaluate(() => {
				(window as Window & { __reloadSentinel?: boolean }).__reloadSentinel = true;
			});
			const failed = page.evaluate(
				() =>
					new Promise<void>((resolve) =>
						window.addEventListener('vite:preloadError', () => resolve(), { once: true })
					)
			);
			// Hovering starts the language menu's load.
			await page.getByRole('button', { name: 'Change language' }).hover();
			await failed;

			expect(await page.evaluate(() => sessionStorage.getItem('sk:preload-reloaded'))).toBeNull();
			expect(
				await page.evaluate(
					() => (window as Window & { __reloadSentinel?: boolean }).__reloadSentinel
				)
			).toBe(true);
			await expect(uploadInFlight(page)).toBeVisible();
		});
	});
});
