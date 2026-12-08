import { expect, type Browser, type Page } from '@playwright/test';
import { ConvexHttpClient } from 'convex/browser';
import { api } from '@repo/backend/convex/_generated/api.js';
import { createTestAccount, signInAsTestUser } from './utils/auth';
import { resolveConvexUrl } from './utils/convex-url';
import { ownTestEmail } from './utils/owned-test-data';
import { getPreviewBypass } from './utils/preview-bypass';
import { guardClientErrors, test } from './utils/test';
import { tourClient } from './utils/tour';
import type { AccountRole, TestAccount } from './utils/types';

// Cheaper layers rejected because: the tour's first-visit admission reads the
// real session, the deployed Convex row and the settled shell, and its focus,
// Sheet modality and placement only exist in a real browser layout.

test.use({ storageState: { cookies: [], origins: [] } });

const MOBILE = { width: 390, height: 640 };
const SMALL = { width: 320, height: 568 };
const DESKTOP = { width: 1280, height: 800 };

const card = (page: Page) => page.getByTestId('tour-card');
const sheet = (page: Page) => page.locator('[data-mobile="true"][data-sidebar="sidebar"]');
const admission = (page: Page) =>
	page.evaluate(() => document.documentElement.dataset.tourAdmission ?? null);

/** Waits for the shell to settle admission and declines a consent banner that held it back. */
async function settleConsent(page: Page) {
	await expect(page.locator('html[data-tour-admission]')).toBeAttached({ timeout: 30_000 });
	if ((await admission(page)) !== 'skipped-consent') return;
	await page
		.getByTestId('analytics-consent-banner')
		.getByRole('button', { name: 'Decline' })
		.click();
	await expect(page.getByTestId('analytics-consent-banner')).toBeHidden();
}

async function freshAccount(page: Page, role: AccountRole = 'user'): Promise<TestAccount> {
	const email = `tour-${role}-${crypto.randomUUID()}@e2e.example.com`;
	ownTestEmail(email, 'userEmails');
	if (role === 'admin') ownTestEmail(email);
	const account = { email, password: 'TestPassword123!', name: 'Tour Tester' };
	await createTestAccount(account, role);
	const viewport = page.viewportSize();
	await page.setViewportSize(DESKTOP);
	await signInAsTestUser(page, account);
	await settleConsent(page);
	if (viewport) await page.setViewportSize(viewport);
	return account;
}

/** A new document with no input since load, the tour's eligible state. */
async function openFresh(page: Page, path: string) {
	await page.goto(path);
	await expect(page.locator('html[data-tour-admission]')).toBeAttached({ timeout: 30_000 });
}

async function stepTitle(page: Page) {
	return (await card(page).getByRole('heading').textContent())?.trim();
}

async function focusIn(page: Page) {
	return page.evaluate(() => {
		const active = document.activeElement;
		return {
			card: !!document.querySelector('[data-testid="tour-card"]')?.contains(active),
			sheet: !!document
				.querySelector('[data-mobile="true"][data-sidebar="sidebar"]')
				?.contains(active),
			main: !!document.getElementById('main-content')?.contains(active),
			app: [...document.querySelectorAll('#main-content, [data-slot="sidebar-inner"]')].some(
				(part) => part.contains(active)
			),
			tag: active?.tagName.toLowerCase() ?? null,
			trigger: active?.getAttribute('data-sidebar') === 'trigger'
		};
	});
}

async function cardFits(page: Page, viewport: { width: number; height: number }) {
	const box = (await card(page).boundingBox())!;
	expect(box.x).toBeGreaterThanOrEqual(16);
	expect(box.y).toBeGreaterThanOrEqual(16);
	expect(box.x + box.width).toBeLessThanOrEqual(viewport.width - 16);
	expect(box.y + box.height).toBeLessThanOrEqual(viewport.height - 16);
}

async function signInElsewhere(browser: Browser, account: TestAccount) {
	const context = await guardClientErrors(
		await browser.newContext({
			storageState: { cookies: [], origins: [] },
			extraHTTPHeaders: getPreviewBypass().headers
		})
	);
	const page = await context.newPage();
	await signInAsTestUser(page, account);
	await settleConsent(page);
	await openFresh(page, '/en/app/community-chat');
	return { context, page };
}

async function startFromMenu(page: Page, scope = page.locator('body')) {
	await scope.locator('#user-menu-trigger').click();
	await page.getByRole('menuitem', { name: 'Take the tour' }).click();
	await expect(card(page)).toBeVisible();
}

test.describe('app tour on a desktop', () => {
	test.use({ viewport: DESKTOP });

	test('a new account walks the tour once and the outcome holds in another browser', async ({
		page,
		browser
	}) => {
		const account = await freshAccount(page);
		await openFresh(page, '/en/app/community-chat');
		expect(await admission(page)).toBe('started');
		await expect(card(page).getByRole('heading')).toBeFocused();
		expect(await stepTitle(page)).toBe('Talk with your community');

		await card(page).getByRole('button', { name: 'Next' }).focus();
		await page.keyboard.press('Tab');
		expect(await focusIn(page)).toMatchObject({ card: false, app: true });
		await expect(card(page)).toBeVisible();
		await card(page).getByRole('button', { name: 'Skip' }).focus();
		await page.keyboard.press('Shift+Tab');
		expect(await focusIn(page)).toMatchObject({ card: false, app: true });

		await card(page).getByRole('button', { name: 'Next' }).click();
		await card(page).getByRole('button', { name: 'Next' }).click();
		await card(page).getByRole('button', { name: 'Done' }).click();
		await expect(card(page)).toHaveCount(0);
		await expect.poll(async () => (await focusIn(page)).trigger).toBe(true);
		const tour = await tourClient(page.request);
		await expect.poll(() => tour.status()).toBe('completed');

		await openFresh(page, '/en/app/community-chat');
		expect(await admission(page)).toBe('finished-before');
		await expect(card(page)).toHaveCount(0);

		const elsewhere = await signInElsewhere(browser, account);
		try {
			expect(await admission(elsewhere.page)).toBe('finished-before');
			await expect(card(elsewhere.page)).toHaveCount(0);
		} finally {
			await elsewhere.context.close();
		}

		await page.locator('#user-menu-trigger').focus();
		await page.keyboard.press('Enter');
		await page.getByRole('menuitem', { name: 'Take the tour' }).focus();
		await page.keyboard.press('Enter');
		await expect(card(page).getByRole('heading')).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(card(page)).toHaveCount(0);
		await expect.poll(() => tour.status()).toBe('dismissed');
	});

	test('an admin sees four steps and a click on a highlighted link dismisses the tour', async ({
		page
	}) => {
		await freshAccount(page, 'admin');
		await openFresh(page, '/en/app/community-chat');
		expect(await admission(page)).toBe('started');
		await expect(card(page).locator('[aria-hidden="true"] > span')).toHaveCount(4);
		await card(page).getByRole('button', { name: 'Next' }).click();
		await card(page).getByRole('button', { name: 'Next' }).click();
		expect(await stepTitle(page)).toBe('Run the app');
		await expect(page.locator('[data-tour="admin-panel"][data-tour-current]')).toBeVisible();

		await card(page).getByRole('button', { name: 'Back' }).click();
		await page.locator('[data-slot="sidebar-inner"] [data-testid="sidebar-nav-ai-chat"]').click();
		await page.waitForURL(/\/app\/ai-chat/);
		await expect(card(page)).toHaveCount(0);
		const tour = await tourClient(page.request);
		await expect.poll(() => tour.status()).toBe('dismissed');
	});

	test('a navigation the upload guard cancels keeps the run', async ({ page }) => {
		const account = await freshAccount(page);
		await openFresh(page, '/en/app/ai-chat');
		await page.waitForURL(/[?&]thread=/);
		await expect(card(page)).toBeVisible();
		await page.route(/\/uploads\/aiChat\?/, () => {});
		const convex = new ConvexHttpClient(resolveConvexUrl()!);
		await convex.mutation(api.tests.resetAiChatFileUploadLimit, {
			secret: process.env.AUTH_E2E_TEST_SECRET!,
			email: account.email
		});
		await page
			.locator('input[type="file"]')
			.first()
			.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') });
		await expect(
			page.getByTestId('attachment-chip').first().getByRole('progressbar')
		).toBeVisible();

		await page
			.locator('[data-slot="sidebar-inner"] [data-testid="sidebar-nav-community-chat"]')
			.click();
		await expect(page).toHaveURL(/\/app\/ai-chat/);
		await expect(card(page)).toBeVisible();
		const tour = await tourClient(page.request);
		await expect.poll(() => tour.status()).toEqual({ step: 'community-chat' });
	});

	test('a reload resumes the run at the step the user last saw', async ({ page }) => {
		await freshAccount(page);
		await openFresh(page, '/en/app/community-chat');
		expect(await stepTitle(page)).toBe('Talk with your community');
		await card(page).getByRole('button', { name: 'Next' }).click();
		await expect(card(page).getByRole('heading')).toHaveText('Ask the AI assistant');
		const tour = await tourClient(page.request);
		await expect.poll(() => tour.status()).toEqual({ step: 'ai-chat' });

		await page.reload();
		await expect(page.locator('html[data-tour-admission]')).toBeAttached({ timeout: 30_000 });
		expect(await admission(page)).toBe('started');
		await expect(card(page).getByRole('heading')).toHaveText('Ask the AI assistant');
	});
});

test.describe('app tour on a phone', () => {
	test.use({ viewport: MOBILE, hasTouch: true });

	test('the card lives in the Sheet, keeps focus there and Escape closes the Sheet it opened', async ({
		page
	}) => {
		await freshAccount(page);
		await openFresh(page, '/en/app/community-chat');
		expect(await admission(page)).toBe('started');
		await expect(sheet(page)).toBeVisible();
		expect(await card(page).evaluate((el) => !!el.closest('[data-mobile="true"]'))).toBe(true);

		for (const title of ['Talk with your community', 'Ask the AI assistant', 'Your account']) {
			if (title !== 'Talk with your community') {
				await card(page).getByRole('button', { name: 'Next' }).click();
			}
			await expect(card(page).getByRole('heading')).toHaveText(title);
			await expect(card(page)).toHaveAttribute('data-placement', /below|above/);
			await cardFits(page, MOBILE);
		}
		await expect(card(page)).toHaveAttribute('data-placement', 'above');

		await card(page).getByRole('button', { name: 'Skip' }).focus();
		const seen = [];
		for (let i = 0; i < 12; i++) {
			await page.keyboard.press('Tab');
			seen.push(await focusIn(page));
		}
		expect(seen.every((focus) => focus.sheet)).toBe(true);
		expect(seen.some((focus) => !focus.card)).toBe(true);
		expect(seen.some((focus, i) => i > 0 && focus.card && !seen[i - 1]!.card)).toBe(true);
		await card(page).getByRole('button', { name: 'Skip' }).focus();
		const back = [];
		for (let i = 0; i < 12; i++) {
			await page.keyboard.press('Shift+Tab');
			back.push(await focusIn(page));
		}
		expect(back.every((focus) => focus.sheet)).toBe(true);
		expect(back.some((focus) => !focus.card)).toBe(true);
		expect(back.some((focus, i) => i > 0 && focus.card && !back[i - 1]!.card)).toBe(true);
		await page
			.locator('#main-content')
			.getByRole('button')
			.first()
			.evaluate((el: HTMLElement) => el.focus());
		await expect.poll(async () => (await focusIn(page)).sheet).toBe(true);

		const backdrop = { x: MOBILE.width - 20, y: MOBILE.height - 40 };
		expect(
			await page.evaluate(
				({ x, y }) => document.elementFromPoint(x, y)?.getAttribute('data-slot'),
				backdrop
			)
		).toBe('sheet-overlay');
		await page.mouse.click(backdrop.x, backdrop.y);
		await expect(sheet(page)).toBeVisible();
		await expect(card(page).getByRole('heading')).toHaveText('Your account');

		await sheet(page).locator('#user-menu-trigger').click({ timeout: 5_000 });
		await expect(page.getByRole('menu')).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(page.getByRole('menu')).toBeHidden();
		await expect(card(page)).toBeVisible();
		const tour = await tourClient(page.request);
		await expect.poll(() => tour.status()).toEqual({ step: 'user-menu' });

		await card(page).getByRole('button', { name: 'Back' }).focus();
		await page.keyboard.press('Escape');
		await expect(card(page)).toHaveCount(0);
		await expect(sheet(page)).toBeHidden();
		await page.keyboard.press('Escape');
		await expect.poll(() => tour.status()).toBe('dismissed');

		await page.locator('[data-sidebar="trigger"]').first().click();
		await expect(sheet(page)).toBeVisible();
		await startFromMenu(page, sheet(page));
		await card(page).getByRole('button', { name: 'Next' }).focus();
		await page.keyboard.press('Escape');
		await expect(card(page)).toHaveCount(0);
		await expect(sheet(page)).toBeVisible();
		await expect.poll(async () => focusIn(page)).toMatchObject({ sheet: true, card: false });
		expect(['a', 'button']).toContain((await focusIn(page)).tag);
	});

	test('same-path navigations keep the run and crossing to desktop abandons it', async ({
		page
	}) => {
		await freshAccount(page);
		await openFresh(page, '/en/app/ai-chat');
		await expect(card(page)).toBeVisible();
		await card(page).getByRole('button', { name: 'Next' }).click();
		await expect(card(page).getByRole('heading')).toHaveText('Ask the AI assistant');

		await page.evaluate(() => {
			const link = document.createElement('a');
			link.href = location.pathname;
			document.body.append(link);
			link.click();
			link.remove();
		});
		await page.waitForURL((url) => url.pathname.endsWith('/app/ai-chat') && url.search === '');
		await page.waitForURL(/[?&]thread=/);
		await expect(sheet(page)).toBeVisible();
		await expect(card(page).getByRole('heading')).toHaveText('Ask the AI assistant');

		await page.setViewportSize(SMALL);
		await expect(card(page)).toBeVisible();
		await cardFits(page, SMALL);
		await card(page).getByRole('button', { name: 'Next' }).click();
		await expect(card(page).getByRole('heading')).toHaveText('Your account');
		await cardFits(page, SMALL);

		await page.setViewportSize(DESKTOP);
		await expect(card(page)).toHaveCount(0);
		await page.setViewportSize(MOBILE);
		await expect(sheet(page)).toBeHidden();
		const tour = await tourClient(page.request);
		await expect.poll(() => tour.status()).toEqual({ step: 'user-menu' });
	});
});
