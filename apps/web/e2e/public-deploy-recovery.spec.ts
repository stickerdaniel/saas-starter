import { expect, type Page } from '@playwright/test';
import { servedByDevServer } from './utils/dev-server';
import { test } from './utils/test';

// The deploy-recovery contract: after a new deploy replaces content-hashed chunks,
// a dynamic import of a now-deleted hash makes Vite fire vite:preloadError. The app
// shell listens for it and hard reloads once to pull the fresh shell, recovering
// from what would otherwise be a blank page. A sessionStorage flag stops a reload
// loop if the shell itself is still served stale.
type SentinelWindow = Window & {
	__reloadSentinel?: boolean;
	__deployReloadArmed?: boolean;
};

// Wait until the root layout has started the app: the inline app shell flips
// __deployReloadArmed true at that point, and from then on a failed import gets the
// one reload per tab. Keying off this readiness flag is deterministic, unlike
// blind-firing vite:preloadError and hoping to land after hydration finishes.
async function waitForBackstop(page: Page) {
	await page.waitForFunction(
		() => (window as SentinelWindow).__deployReloadArmed === true,
		undefined,
		{ timeout: 30_000 }
	);
}

test.describe('deploy stale-chunk recovery', () => {
	test('a failed chunk preload triggers a single full reload', async ({ page }) => {
		// A light prerendered page: the home hero is a heavy WebGL scene that delays
		// hydration on a GPU-less CI runner, which would race the listener attaching.
		const response = await page.goto(`/en/privacy?cb=${Date.now()}`);
		expect(response?.headers()['content-type']).toContain('text/html');
		await waitForBackstop(page);

		// A full reload (what the backstop does) wipes this; a client update keeps it.
		await page.evaluate(() => {
			(window as SentinelWindow).__reloadSentinel = true;
		});

		// Fire vite:preloadError once the backstop is wired. It sets
		// sk:preload-reloaded and hard reloads once; the flag persists across the
		// reload, so the flag turning "1" proves the backstop ran.
		await page.evaluate(() => window.dispatchEvent(new Event('vite:preloadError')));
		await expect
			.poll(() =>
				page.evaluate(() => sessionStorage.getItem('sk:preload-reloaded')).catch(() => null)
			)
			.toBe('1');

		// The reload cleared the sentinel.
		await expect
			.poll(() =>
				page.evaluate(() => (window as SentinelWindow).__reloadSentinel).catch(() => undefined)
			)
			.toBeFalsy();

		// A second failure in the same tab must not reload again: the sessionStorage
		// guard short-circuits the listener, so the freshly set sentinel survives.
		await page.evaluate(() => {
			(window as SentinelWindow).__reloadSentinel = true;
		});
		for (let i = 0; i < 4; i++) {
			await page
				.evaluate(() => window.dispatchEvent(new Event('vite:preloadError')))
				.catch(() => {});
			await page.waitForTimeout(250);
		}
		expect(await page.evaluate(() => (window as SentinelWindow).__reloadSentinel)).toBe(true);
	});
});

// Cheaper layers rejected because: only a browser reports a missing entry file the
// way SvelteKit's inline start script meets it, outside Vite's preload wrapper.
test.describe('deploy recovery of a page that failed to start', () => {
	test.use({
		allowedClientErrors: [
			/^Failed to fetch dynamically imported module: \S+\/_app\/immutable\/entry\/start\.\S+\.js$/
		]
	});

	test('a missing entry file reloads the page until it starts', async ({ page }) => {
		let documents = 0;
		page.on('request', (request) => {
			if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++;
		});
		await page.route('**/_app/immutable/entry/start.*.js', (route) =>
			documents <= 2 ? route.fulfill({ status: 404, body: '' }) : route.fallback()
		);

		await page.goto('/en/privacy');
		test.skip(
			await servedByDevServer(page),
			'The dev server serves modules from source, never as hashed /_app/immutable/ chunks'
		);
		await expect(page.locator('html[data-hydrated]')).toBeAttached({ timeout: 30_000 });
		expect(documents).toBe(3);
	});
});

// Cheaper layers rejected because: the reload follows a real failed dynamic import
// on the landing, which only a browser that runs the landing's scripts produces.
test.describe('deploy stale-chunk recovery on the landing', () => {
	const FAILED_IMPORT =
		/^Failed to fetch dynamically imported module: \S+\/_app\/immutable\/\S+\.js$/;
	const allowed: RegExp[] = [];
	test.use({ allowedClientErrors: allowed });

	test('a missing support chunk reloads the landing once and support opens', async ({
		page,
		clientErrors
	}) => {
		allowed.length = 0;
		const documents = new Set<number>();
		const preloadErrors: number[] = [];
		await page.exposeBinding('__e2eRecoveryProbe', ({ frame }, kind: string, origin: number) => {
			if (frame !== page.mainFrame()) return;
			if (kind === 'document') documents.add(origin);
			if (kind === 'preloadError') preloadErrors.push(origin);
		});
		await page.addInitScript(() => {
			const report = (window as unknown as Record<string, (kind: string, origin: number) => void>)
				.__e2eRecoveryProbe;
			report('document', performance.timeOrigin);
			window.addEventListener('vite:preloadError', () =>
				report('preloadError', performance.timeOrigin)
			);
		});

		let failedUrl: string | null = null;
		let replaced = false;
		page.on('request', (request) => {
			if (failedUrl && request.isNavigationRequest() && request.frame() === page.mainFrame()) {
				replaced = true;
			}
		});
		await page.route('**/_app/immutable/**/*.js', async (route) => {
			if (replaced) return route.fallback();
			const url = route.request().url();
			if (failedUrl) {
				return url === failedUrl ? route.fulfill({ status: 404, body: '' }) : route.fallback();
			}
			const response = await route.fetch();
			const body = await response.text();
			if (body.includes('support.screenshot.error.email_subject')) failedUrl ??= url;
			if (url === failedUrl) return route.fulfill({ status: 404, body: '' });
			return route.fulfill({ response, body });
		});

		await page.goto('/en?support=open');
		test.skip(
			await servedByDevServer(page),
			'The dev server serves modules from source, never as hashed /_app/immutable/ chunks'
		);
		await expect(page.getByRole('button', { name: 'Close feedback' })).toBeVisible({
			timeout: 30_000
		});
		await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
		expect(failedUrl).not.toBeNull();

		await expect.poll(() => preloadErrors.length).toBe(1);
		const [firstDocument] = documents;
		expect(preloadErrors[0]).toBe(firstDocument);
		await page.waitForTimeout(3_000);
		expect(documents.size).toBe(2);
		expect(await page.evaluate(() => sessionStorage.getItem('sk:preload-reloaded'))).toBe('1');

		const exact = new RegExp(
			`^Failed to fetch dynamically imported module: ${(failedUrl ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`
		);
		allowed.push(exact);
		const failedImports = clientErrors.filter((message) => FAILED_IMPORT.test(message));
		expect(failedImports.length).toBeLessThanOrEqual(1);
		expect(failedImports.every((message) => exact.test(message))).toBe(true);
	});
});
