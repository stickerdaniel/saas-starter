import { expect, type Page } from '@playwright/test';
import { guardClientErrors, test } from './utils/test';
import { ConvexHttpClient } from 'convex/browser';
import { api } from '@repo/backend/convex/_generated/api.js';
import { resolveConvexUrl } from './utils/convex-url';
import { resolveSiteUrl } from './utils/site-url';
import { submitSignInForm, waitForAuthenticated } from './utils/auth';
import { getPreviewBypass } from './utils/preview-bypass';
import { ownTestEmail } from './utils/owned-test-data';
import { completeAppTour } from './utils/tour';

// Cheaper layers rejected because: the authenticated route handoff, browser
// WebAuthn ceremony, and persisted registration must agree on the deployed
// origin. A request-only check cannot perform the authenticator ceremony.
test.use({ storageState: { cookies: [], origins: [] } });

// On the local dev server at load 80 of 32 cores, the passkey sign-in ran past 30 s. With a
// client entry 6.5 s late, it passed after 53 s.
test.describe.configure({ timeout: 90_000 });

const password = 'PasskeyTestPassword123!';
// The query holds a double slash and the hash a nested path, which route resolution would rewrite.
const destination = '/en/app/community-chat?source=https://example.com/invite#latest//replies';
const home = '/en/app/community-chat';
const at = (target: string) => (url: URL) => url.href === new URL(target, resolveSiteUrl()).href;
const documentAt = (page: Page, target: string) =>
	page.waitForEvent('domcontentloaded', {
		predicate: (loaded) => at(target)(new URL(loaded.url()))
	});
const client = () => new ConvexHttpClient(resolveConvexUrl()!);
const secret = () => process.env.AUTH_E2E_TEST_SECRET!;

test('offers, registers and uses a passkey while preserving the destination', async ({
	page
}, testInfo) => {
	const email = `passkey-${Date.now()}@e2e.example.com`;
	ownTestEmail(email, 'userEmails');
	try {
		const signup = await page.request.post('/api/auth/sign-up/email', {
			headers: { Origin: resolveSiteUrl() },
			data: { email, password, name: 'Daniel Example' }
		});
		expect(signup.ok()).toBe(true);
		await client().mutation(api.tests.verifyTestUserEmail, { email, secret: secret() });
		await page.context().clearCookies();
		const cdp = await page.context().newCDPSession(page);
		await cdp.send('WebAuthn.enable');
		const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
			options: {
				protocol: 'ctap2',
				transport: 'internal',
				hasResidentKey: true,
				hasUserVerification: true,
				isUserVerified: true,
				automaticPresenceSimulation: true
			}
		});
		await page.goto(`/en/signin?redirectTo=${encodeURIComponent(destination)}`);
		await submitSignInForm(page, email, password);
		await expect(
			page.getByRole('heading', { name: 'Make your next sign-in easier' })
		).toBeVisible();
		expect(
			(await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials
		).toHaveLength(0);
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.screenshot({ path: testInfo.outputPath('passkey-desktop.png') });
		await page.setViewportSize({ width: 390, height: 844 });
		await page.screenshot({ path: testInfo.outputPath('passkey-mobile.png') });
		await page.getByLabel('Passkey name', { exact: true }).fill('E2E passkey');
		await page.getByRole('button', { name: 'Create passkey', exact: true }).click();
		await page.waitForURL(at(destination));
		await expect(page.getByText('Passkey added successfully', { exact: true })).toBeVisible();
		const registered = await (
			await page.request.get('/api/auth/passkey/list-user-passkeys')
		).json();
		expect(registered).toHaveLength(1);
		expect(registered[0].name).toBe('E2E passkey');
		expect(
			await page.evaluate(() => JSON.parse(localStorage.getItem('auth:last-auth-method') ?? 'null'))
		).toBeNull();
		await page.screenshot({ path: testInfo.outputPath('passkey-success.png') });
		await page.setViewportSize({ width: 1440, height: 900 });

		await page.request.post('/api/auth/sign-out', { headers: { Origin: resolveSiteUrl() } });
		await page.context().clearCookies();
		await page.goto(`/en/signin?redirectTo=${encodeURIComponent(destination)}`);
		const returned = documentAt(page, destination);
		await submitSignInForm(page, email, password);
		await returned;
		await expect(page.getByRole('heading', { name: 'Make your next sign-in easier' })).toHaveCount(
			0
		);

		await page.request.post('/api/auth/sign-out', { headers: { Origin: resolveSiteUrl() } });
		await page.context().clearCookies();
		await page.goto('/en/signin');
		const signedIn = documentAt(page, home);
		await page.getByRole('button', { name: 'Sign in with Passkey', exact: true }).click();
		await signedIn;
		await expect(page.locator('#user-menu-trigger')).toBeVisible();
		expect(
			await page.evaluate(() => JSON.parse(localStorage.getItem('auth:last-auth-method') ?? 'null'))
		).toBe('passkey');

		await page.goto('/en/app/settings?tab=security');
		await page.getByRole('button', { name: 'Delete passkey', exact: true }).click();
		await expect(page.getByText('Passkey deleted', { exact: true })).toBeVisible();
		await page.goto('about:blank');
		await expect
			.poll(async () => (await page.request.get('/api/auth/passkey/list-user-passkeys')).json())
			.toEqual([]);
	} finally {
		await client().action(api.tests.deleteTestUser, { email, secret: secret() });
	}
});

// Cheaper layers rejected because: this verifies that the authenticated backend
// remembers the choice across sessions and browsers, beyond localStorage.
test('remembers Not now on another browser for the same account', async ({ page, browser }) => {
	const email = `passkey-defer-${Date.now()}@e2e.example.com`;
	ownTestEmail(email, 'userEmails');
	try {
		const signup = await page.request.post('/api/auth/sign-up/email', {
			headers: { Origin: resolveSiteUrl() },
			data: { email, password, name: 'Passkey Deferral' }
		});
		expect(signup.ok()).toBe(true);
		await client().mutation(api.tests.verifyTestUserEmail, { email, secret: secret() });
		await page.context().clearCookies();
		await page.goto('/en/signin');
		await submitSignInForm(page, email, password);
		const deferred = documentAt(page, home);
		await page.getByRole('button', { name: 'Not now', exact: true }).click();
		await deferred;
		await expect(page.locator('#user-menu-trigger')).toBeVisible();
		const otherBrowser = await guardClientErrors(
			await browser.newContext({
				storageState: { cookies: [], origins: [] },
				extraHTTPHeaders: getPreviewBypass().headers
			})
		);
		try {
			const otherPage = await otherBrowser.newPage();
			await otherPage.goto(`${resolveSiteUrl()}/en/signin`);
			const signedIn = documentAt(otherPage, home);
			await submitSignInForm(otherPage, email, password);
			await signedIn;
			await expect(otherPage.locator('#user-menu-trigger')).toBeVisible();
			await expect(
				otherPage.getByRole('heading', { name: 'Make your next sign-in easier' })
			).toHaveCount(0);
		} finally {
			await otherBrowser.close();
		}
	} finally {
		await client().action(api.tests.deleteTestUser, { email, secret: secret() });
	}
});

type SyncFrame = {
	type?: string;
	modifications?: Array<{ type?: string; queryId?: number; udfPath?: string; value?: unknown }>;
};

/** The values the Convex server sends this page for `users:viewer`. */
async function recordViewer(page: Page): Promise<unknown[]> {
	const viewerQueries = new Set<number>();
	const values: unknown[] = [];
	const frame = (raw: string | Buffer): SyncFrame =>
		typeof raw === 'string' && raw.startsWith('{') ? JSON.parse(raw) : {};
	await page.routeWebSocket(/\/api\/[^/]+\/sync/, (ws) => {
		const server = ws.connectToServer();
		ws.onMessage((raw) => {
			const sent = frame(raw);
			if (sent.type === 'ModifyQuerySet')
				for (const { type, queryId, udfPath } of sent.modifications ?? [])
					if (type === 'Add' && udfPath === 'users:viewer' && queryId !== undefined)
						viewerQueries.add(queryId);
			server.send(raw);
		});
		server.onMessage((raw) => {
			const received = frame(raw);
			if (received.type === 'Transition')
				for (const { type, queryId, value } of received.modifications ?? [])
					if (type === 'QueryUpdated' && queryId !== undefined && viewerQueries.has(queryId))
						values.push(value);
			ws.send(raw);
		});
	});
	return values;
}

// Cheaper layers rejected because: the passkey client loads on demand, and only a browser
// performs the WebAuthn ceremony, follows the full-page redirect and opens the destination's
// authenticated Convex connection.
test('signs in with a passkey into an authenticated destination', async ({ page }) => {
	const email = `passkey-signin-${Date.now()}@e2e.example.com`;
	ownTestEmail(email, 'userEmails');
	try {
		const signup = await page.request.post('/api/auth/sign-up/email', {
			headers: { Origin: resolveSiteUrl() },
			data: { email, password, name: 'Passkey Signin' }
		});
		expect(signup.ok()).toBe(true);
		await client().mutation(api.tests.verifyTestUserEmail, { email, secret: secret() });
		await page.context().clearCookies();
		const signin = await page.request.post('/api/auth/sign-in/email', {
			headers: { Origin: resolveSiteUrl() },
			data: { email, password }
		});
		expect(signin.ok()).toBe(true);
		const cdp = await page.context().newCDPSession(page);
		await cdp.send('WebAuthn.enable');
		const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
			options: {
				protocol: 'ctap2',
				transport: 'internal',
				hasResidentKey: true,
				hasUserVerification: true,
				isUserVerified: true,
				automaticPresenceSimulation: true
			}
		});
		await page.goto('/en/app/settings?tab=security');
		await waitForAuthenticated(page);
		await page.getByRole('button', { name: 'Add Passkey', exact: true }).click();
		await expect(page.getByText('Passkey added successfully', { exact: true })).toBeVisible({
			timeout: 30_000
		});
		expect(
			(await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials
		).toHaveLength(1);

		await page.goto('about:blank');
		await page.request.post('/api/auth/sign-out', { headers: { Origin: resolveSiteUrl() } });
		await page.context().clearCookies();
		await page.goto('/en/signin');
		const viewer = await recordViewer(page);
		const signedIn = documentAt(page, home);
		await page.getByRole('button', { name: 'Sign in with Passkey', exact: true }).click();
		await signedIn;
		await expect(page.locator('html[data-hydrated] #user-menu-trigger')).toBeVisible({
			timeout: 30_000
		});
		await expect(page.locator('#user-menu-trigger')).toContainText(email);
		await expect
			.poll(() =>
				viewer.some(
					(value) =>
						typeof value === 'object' && value !== null && 'email' in value && value.email === email
				)
			)
			.toBe(true);
	} finally {
		await client().action(api.tests.deleteTestUser, { email, secret: secret() });
	}
});

// Cheaper layers rejected because: the sidebar remounts its content when the viewport crosses
// the mobile breakpoint, and only a real browser layout reproduces that switch.
test('keeps the OAuth offer in the sidebar across the mobile breakpoint', async ({ page }) => {
	const email = `passkey-sidebar-${Date.now()}@e2e.example.com`;
	ownTestEmail(email, 'userEmails');
	try {
		const signup = await page.request.post('/api/auth/sign-up/email', {
			headers: { Origin: resolveSiteUrl() },
			data: { email, password, name: 'Passkey Sidebar' }
		});
		expect(signup.ok()).toBe(true);
		await client().mutation(api.tests.verifyTestUserEmail, { email, secret: secret() });
		await page.context().clearCookies();
		const signin = await page.request.post('/api/auth/sign-in/email', {
			headers: { Origin: resolveSiteUrl() },
			data: { email, password }
		});
		expect(signin.ok()).toBe(true);
		await completeAppTour(page.request);
		await page.setViewportSize({ width: 1440, height: 900 });
		// The Google callback lands with this marker already stored; a real provider round trip is
		// out of reach. Seeding only this document keeps any other hydrating page from consuming it.
		const callbackMarker = await page.addInitScript(() =>
			sessionStorage.setItem('auth:pending-oauth-provider', JSON.stringify('google'))
		);
		await page.goto('/en/app/community-chat');
		await callbackMarker.dispose();
		const name = page.getByRole('textbox', { name: 'Passkey name', exact: true });
		await expect(name).toBeVisible();
		await page.setViewportSize({ width: 390, height: 844 });
		await page.getByRole('button', { name: 'Toggle Sidebar', exact: true }).click();
		await expect(name).toBeVisible();
		await page.getByRole('button', { name: 'Not now', exact: true }).click();
		await expect(name).toHaveCount(0);
	} finally {
		await client().action(api.tests.deleteTestUser, { email, secret: secret() });
	}
});
