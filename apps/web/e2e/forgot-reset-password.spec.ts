import { waitForAuthenticated } from './utils/auth';
import { expect, type Page, type Route } from '@playwright/test';
import { test } from './utils/test';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import 'varlock/auto-load';
import { ConvexHttpClient } from 'convex/browser';
import { api } from '@repo/backend/convex/_generated/api.js';
import { resolveConvexUrl } from './utils/convex-url';
import { resolveSiteUrl } from './utils/site-url';
import { getPreviewBypass } from './utils/preview-bypass';
import { ownTestEmail } from './utils/owned-test-data';

// This test runs without auth state - tests unauthenticated behavior
test.use({ storageState: { cookies: [], origins: [] } });

// All gotos pin the locale: unprefixed paths are redirected by
// src/hooks.server.ts based on Accept-Language (see the precedent in
// e2e/upgrade-checkout-failure.spec.ts), which would serve translated copy
// on non-English runners.
//
// Keep every flow in English except the recovery pass below, which deliberately
// selects German. The locale prefix is part of what must survive the chain, and
// a lost prefix looks the same as a preserved prefix in the default locale.
// That test selects by test ID, so translated copy adds no selector cost.

const testSecret = process.env.AUTH_E2E_TEST_SECRET!;

/**
 * Opens a password form once its field is enabled. Both forms enable their fields only
 * after hydration, so that is the readiness these tests need. Waiting for `load` would
 * also wait for unrelated resources such as the auth panel image.
 */
async function openForm(page: Page, path: string, field: string) {
	await page.goto(path, { waitUntil: 'commit' });
	await expect(page.getByTestId(field)).toBeEnabled({ timeout: 30000 });
}

async function submitForgotPassword(page: Page, email: string) {
	await openForm(page, '/en/forgot-password', 'forgot-password-email-input');
	// Asserted before the submit as well, so that the after-check below cannot pass
	// by the element having never rendered.
	await expect(page.getByTestId('forgot-password-description')).toBeVisible();
	await page.getByTestId('forgot-password-email-input').fill(email);
	await page.getByTestId('forgot-password-submit-button').click();
	const message = page.getByTestId('forgot-password-success-message');
	await expect(message).toBeVisible({ timeout: 10000 });
	// The subtitle promises a mail outright. Leaving it up next to the conditional
	// message would put both claims on screen at once, which is the overstatement
	// the conditional wording exists to remove.
	await expect(page.getByTestId('forgot-password-description')).toHaveCount(0);
	return (await message.innerText()).trim();
}

const getConvexClient = () => {
	const convexUrl = resolveConvexUrl();
	if (!convexUrl) {
		throw new Error('Convex URL not configured (set PUBLIC_CONVEX_URL or start local dev server)');
	}
	return new ConvexHttpClient(convexUrl);
};

test.describe('Forgot Password', () => {
	test('shows validation error for invalid email', async ({ page }) => {
		await openForm(page, '/en/forgot-password', 'forgot-password-email-input');
		await expect(page.getByTestId('forgot-password-submit-button')).toBeEnabled({
			timeout: 30000
		});

		// Try to submit with invalid email (browser validation disabled with novalidate)
		await page.getByTestId('forgot-password-email-input').fill('notanemail');
		await page.getByTestId('forgot-password-submit-button').click();

		// Should show our styled validation error
		await expect(page.getByTestId('forgot-password-email-error')).toBeVisible({ timeout: 5000 });

		// Should still be on forgot-password page
		await expect(page).toHaveURL(/forgot-password/);
	});

	/**
	 * Account enumeration guard. Better Auth answers /request-password-reset
	 * identically whether or not the address has an account, and the screen must
	 * not undo that by rendering something the API never told it. Submitting a
	 * seeded address and an address that cannot exist has to leave the user
	 * looking at the same words.
	 */
	test('says the same thing for a known and an unknown address', async ({
		page,
		workerAccounts
	}) => {
		// Both answers must come from the checked-in copy. Local E2E runs a dev server,
		// so a leak of live Tolgee would render whatever the Tolgee project holds; a
		// stale record served here makes that leak fail the wording check below.
		const stale = JSON.parse(
			fs.readFileSync(
				fileURLToPath(import.meta.resolve('@repo/product-config/src/i18n/en.json')),
				'utf-8'
			)
		);
		stale.auth.messages.reset_link_sent = 'Check your email for a reset link.';
		await page.route('**/v2/projects/**', (route) => route.fulfill({ json: { en: stale } }));

		const known = await submitForgotPassword(page, workerAccounts.user.email);
		const unknown = await submitForgotPassword(
			page,
			`definitely-not-registered-${Date.now()}@e2e.example.com`
		);

		expect(known).toBe(unknown);
		// The wording stays conditional: the endpoint reports success even when the
		// address has no account, and Better Auth swallows a failing send, so the
		// screen can claim neither that an account exists nor that mail went out.
		expect(known.toLowerCase()).toContain('if an account exists');
	});

	// The answer names the address it was given, so it must not outlive that
	// address in the field. Nothing clears it on the next submit either, because a
	// validation failure returns before the reset.
	test('drops the answer when the address changes', async ({ page }) => {
		await submitForgotPassword(page, `stale-${Date.now()}@e2e.example.com`);

		await page.getByTestId('forgot-password-email-input').fill('not-an-email');

		await expect(page.getByTestId('forgot-password-success-message')).toHaveCount(0);
		await expect(page.getByTestId('forgot-password-description')).toBeVisible();
	});

	/**
	 * The subtitle promises a mail outright, so it has to give way to any answer,
	 * not only to a successful one. The failing request is faked because a real
	 * backend failure is not reachable from a test.
	 */
	test('drops the delivery promise when the request fails', async ({ page }) => {
		await page.route('**/request-password-reset', (route: Route) =>
			route.fulfill({
				status: 500,
				contentType: 'application/json',
				body: JSON.stringify({ message: 'Internal Server Error' })
			})
		);
		await openForm(page, '/en/forgot-password', 'forgot-password-email-input');
		await expect(page.getByTestId('forgot-password-description')).toBeVisible();

		await page.getByTestId('forgot-password-email-input').fill('someone@e2e.example.com');
		await page.getByTestId('forgot-password-submit-button').click();

		await expect(page.getByTestId('forgot-password-form-error')).toBeVisible({ timeout: 10000 });
		await expect(page.getByTestId('forgot-password-description')).toHaveCount(0);
		await expect(page.getByTestId('forgot-password-success-message')).toHaveCount(0);
	});

	test('navigates back to signin', async ({ page }) => {
		await page.goto('/en/forgot-password');
		await page.waitForLoadState('domcontentloaded');

		// Click back to sign in link
		await page.getByTestId('forgot-password-back-link').click();

		// Should navigate to signin
		await expect(page).toHaveURL(/signin/);
	});
});

test.describe('Reset Password', () => {
	test('shows error when token is missing', async ({ page }) => {
		await openForm(page, '/en/reset-password', 'reset-password-password-input');
		await expect(page.getByTestId('reset-password-submit-button')).toBeEnabled({
			timeout: 30000
		});

		// Fill in passwords
		await page.getByTestId('reset-password-password-input').fill('NewPassword123');
		await page.getByTestId('reset-password-confirm-input').fill('NewPassword123');

		// Submit
		await page.getByTestId('reset-password-submit-button').click();

		// Should show error about missing token
		const formError = page.getByTestId('reset-password-form-error');
		await expect(formError).toBeVisible({ timeout: 5000 });
	});

	test('shows validation error for password mismatch', async ({ page }) => {
		// Navigate with a dummy token (will fail on submit, but we can test client validation)
		await openForm(page, '/en/reset-password?token=dummy-token', 'reset-password-password-input');
		await expect(page.getByTestId('reset-password-submit-button')).toBeEnabled({
			timeout: 30000
		});

		// Fill in mismatched passwords
		await page.getByTestId('reset-password-password-input').fill('Password123');
		await page.getByTestId('reset-password-confirm-input').fill('DifferentPassword123');

		// Submit
		await page.getByTestId('reset-password-submit-button').click();

		// Should show mismatch error on the confirm field
		await expect(page.getByTestId('reset-password-confirm-error')).toBeVisible({
			timeout: 5000
		});
	});

	test('shows validation error for weak password', async ({ page }) => {
		await openForm(page, '/en/reset-password?token=dummy-token', 'reset-password-password-input');
		await expect(page.getByTestId('reset-password-submit-button')).toBeEnabled({
			timeout: 30000
		});

		// Fill in weak password (no uppercase)
		await page.getByTestId('reset-password-password-input').fill('weakpass1');
		await page.getByTestId('reset-password-confirm-input').fill('weakpass1');

		// Submit
		await page.getByTestId('reset-password-submit-button').click();

		// Should show password requirement errors on the password field
		await expect(page.getByTestId('reset-password-password-error')).toBeVisible({
			timeout: 5000
		});
	});

	test('navigates back to signin', async ({ page }) => {
		await page.goto('/en/reset-password?token=dummy');
		await page.waitForLoadState('domcontentloaded');

		// Click back to sign in link
		await page.getByTestId('reset-password-back-link').click();

		// Should navigate to signin
		await expect(page).toHaveURL(/signin/);
	});

	/**
	 * Cheaper layers rejected because this failure crosses a chain of real
	 * navigations that no cheaper layer performs. Better Auth's redirect from the
	 * reset link, the hook that handles it, and the following sign-in are three
	 * shipped round trips. The assertion covers the final browser URL including its
	 * fragment, which is browser state rather than a response body. A request-only
	 * spec also cannot reach this because every step follows a rendered link, and a
	 * rendered link was the exact place that lost the destination.
	 *
	 * This shares the revocation setup instead of repeating it. Creating, verifying,
	 * and signing in the account is most of the cost for both assertions.
	 */
	test('recovering a password revokes other sessions and keeps the destination', async ({
		page,
		playwright
	}) => {
		const client = getConvexClient();
		const siteUrl = resolveSiteUrl();
		const bypass = getPreviewBypass();

		// Deep, localized, and carrying both a query and fragment. The callback grammar
		// rejects the fragment outright, and the page deliberately does not recognize
		// `tab=profile`, so recomputing the destination is distinguishable from forwarding it.
		const destination = '/de/app/settings?tab=profile#section';
		const encodedDestination = encodeURIComponent(destination);
		const resetCallback = `/de/reset-password?redirectTo=${encodedDestination}`;

		// Dedicated user: resetting the worker user's password would break the worker's other specs
		const email = `test-reset-revoke-${Date.now()}@e2e.example.com`;
		const password = 'OldPassword123!';
		const newPassword = 'NewPassword456!';

		// Separate cookie jar simulating another device's session that the reset must revoke
		const otherSession = await playwright.request.newContext({
			baseURL: siteUrl,
			extraHTTPHeaders: { Origin: siteUrl, ...bypass.headers }
		});

		try {
			ownTestEmail(email, 'userEmails');
			const signUp = await otherSession.post('/api/auth/sign-up/email', {
				data: { email, password, name: 'E2E Reset Revoke' }
			});
			expect(signUp.ok()).toBeTruthy();

			const verifyResult = await client.mutation(api.tests.verifyTestUserEmail, {
				email,
				secret: testSecret
			});
			expect(verifyResult.success).toBeTruthy();

			// Establish the session that should be revoked by the password reset
			const signIn = await otherSession.post('/api/auth/sign-in/email', {
				data: { email, password }
			});
			expect(signIn.ok()).toBeTruthy();

			const sessionBefore = await otherSession.get('/api/auth/get-session');
			expect(await sessionBefore.json()).not.toBeNull();

			// Start after the gate on the sign-in page with the destination still attached.
			const signInPath = `/de/signin?redirectTo=${encodedDestination}`;

			// Check server-rendered markup before any script runs. The hydrated href below
			// cannot distinguish the cases by itself because a browser-cached value would
			// stay correct after the first paint had already lost the destination. `resolve`
			// returns a relative href during SSR, so this assertion checks only the query.
			const serverHtml = await (await page.request.get(signInPath)).text();
			expect(serverHtml).toContain(`forgot-password?redirectTo=${encodedDestination}`);

			await page.goto(signInPath);
			await page.waitForLoadState('domcontentloaded');
			const forgotLink = page.getByTestId('signin-forgot-password-link');
			await expect(forgotLink).toHaveAttribute(
				'href',
				`/de/forgot-password?redirectTo=${encodedDestination}`
			);

			await forgotLink.click();
			await expect(page).toHaveURL(`/de/forgot-password?redirectTo=${encodedDestination}`);

			// Request the reset through the user flow and inspect what the page actually sends.
			// Delivery is skipped for @e2e.example.com addresses, so the token is read
			// from the backend's verification model instead of a mailbox.
			await expect(page.getByTestId('forgot-password-email-input')).toBeEnabled({ timeout: 30000 });
			await page.getByTestId('forgot-password-email-input').fill(email);
			const resetRequest = page.waitForRequest(
				(request) =>
					request.url().includes('/request-password-reset') && request.method() === 'POST'
			);
			await page.getByTestId('forgot-password-submit-button').click();
			await expect(page.getByTestId('forgot-password-success-message')).toBeVisible({
				timeout: 10000
			});
			// Put the reset page here and carry the destination one level deeper. Supplying
			// the destination itself would attach a valid token to that destination.
			expect((await resetRequest).postDataJSON()).toMatchObject({
				email,
				redirectTo: resetCallback
			});

			let token: string | null = null;
			await expect
				.poll(
					async () => {
						({ token } = await client.mutation(api.tests.getPasswordResetToken, {
							email,
							secret: testSecret
						}));
						return token;
					},
					{ timeout: 15000 }
				)
				.toBeTruthy();

			// Follow the link from the email instead of constructing a reset URL. Better
			// Auth decides what reaches the form at this endpoint.
			await page.goto(
				`/api/auth/reset-password/${token}?callbackURL=${encodeURIComponent(resetCallback)}`
			);
			await page.waitForLoadState('domcontentloaded');
			const onResetForm = new URL(page.url());
			expect(onResetForm.pathname).toBe('/de/reset-password');
			expect(onResetForm.searchParams.get('token')).toBeTruthy();
			expect(onResetForm.searchParams.get('redirectTo')).toBe(destination);

			await expect(page.getByTestId('reset-password-password-input')).toBeEnabled({
				timeout: 30000
			});
			await page.getByTestId('reset-password-password-input').fill(newPassword);
			await page.getByTestId('reset-password-confirm-input').fill(newPassword);
			await page.getByTestId('reset-password-submit-button').click();
			await expect(page.getByTestId('reset-password-success-message')).toBeVisible({
				timeout: 10000
			});

			// revokeSessionsOnPasswordReset must have invalidated the other session
			const sessionAfter = await otherSession.get('/api/auth/get-session');
			expect(await sessionAfter.json()).toBeNull();

			// Follow the success message's link, the last place that can lose the destination.
			// The consumed token stays behind.
			const signInLink = page.getByTestId('reset-password-signin-link');
			await expect(signInLink).toHaveAttribute(
				'href',
				`/de/signin?redirectTo=${encodedDestination}`
			);
			await signInLink.click();
			await expect(page).toHaveURL(`/de/signin?redirectTo=${encodedDestination}`);

			await expect(page.getByTestId('email-input')).toBeEnabled({ timeout: 30000 });
			await page.getByTestId('email-input').fill(email);
			await page.getByTestId('password-input').fill(newPassword);
			const signInSubmission = page.waitForRequest(
				(request) => request.url().includes('/sign-in/email') && request.method() === 'POST'
			);
			await page.getByTestId('signin-button').click();

			// Better Auth reads this field twice and uses it as the recovery link after a
			// rejection. It carries the destination instead of being the destination because
			// the validated grammar forbids fragments. Inspect fields individually so a
			// failure never prints the request body containing the password.
			const signInBody = (await signInSubmission).postDataJSON();
			expect(signInBody.email).toBe(email);
			expect(signInBody.callbackURL).toBe(`/de/signin?redirectTo=${encodedDestination}`);

			await waitForAuthenticated(page);
			await expect(page).toHaveURL(destination, { timeout: 30000 });
			const landed = new URL(page.url());
			expect(`${landed.pathname}${landed.search}${landed.hash}`).toBe(destination);
		} finally {
			await otherSession.dispose();
			await client
				.mutation(api.tests.deleteTestUser, { email, secret: testSecret })
				.catch(() => {});
		}
	});
});

test.describe('Change Password', () => {
	/**
	 * Cheaper layers rejected because the password change commits through a Convex
	 * mutation that only a deployed backend runs within its transaction limits, and
	 * the revoked session is observable only through the deployed session endpoint.
	 * No page opens, so the spec stays request-only.
	 */
	test('a change with revokeOtherSessions ends the other device and keeps the caller', async ({
		playwright
	}) => {
		const client = getConvexClient();
		const siteUrl = resolveSiteUrl();
		const bypass = getPreviewBypass();
		const email = `test-change-revoke-${Date.now()}@e2e.example.com`;
		const password = 'OldPassword123!';
		const newPassword = 'NewPassword456!';
		const device = () =>
			playwright.request.newContext({
				baseURL: siteUrl,
				extraHTTPHeaders: { Origin: siteUrl, ...bypass.headers }
			});
		const caller = await device();
		const other = await device();
		const fresh = await device();
		const signIn = (context: typeof caller, secret: string) =>
			context.post('/api/auth/sign-in/email', { data: { email, password: secret } });
		const sessionEmail = async (context: typeof caller) => {
			const response = await context.get('/api/auth/get-session');
			expect(response.status()).toBe(200);
			const body = (await response.json()) as { user: { email: string } } | null;
			return body?.user.email ?? null;
		};

		try {
			ownTestEmail(email, 'userEmails');
			const signUp = await caller.post('/api/auth/sign-up/email', {
				data: { email, password, name: 'E2E Change Revoke' }
			});
			expect(signUp.ok()).toBeTruthy();
			const verifyResult = await client.mutation(api.tests.verifyTestUserEmail, {
				email,
				secret: testSecret
			});
			expect(verifyResult.success).toBeTruthy();
			expect((await signIn(caller, password)).ok()).toBeTruthy();
			expect((await signIn(other, password)).ok()).toBeTruthy();
			expect(await sessionEmail(other)).toBe(email);

			const change = await caller.post('/api/auth/change-password', {
				data: { currentPassword: password, newPassword, revokeOtherSessions: true }
			});
			expect(change.status()).toBe(200);

			expect(await sessionEmail(other)).toBeNull();
			expect(await sessionEmail(caller)).toBe(email);
			expect((await signIn(fresh, newPassword)).ok()).toBeTruthy();
		} finally {
			await Promise.all([caller.dispose(), other.dispose(), fresh.dispose()]);
			await client
				.mutation(api.tests.deleteTestUser, { email, secret: testSecret })
				.catch(() => {});
		}
	});
});
