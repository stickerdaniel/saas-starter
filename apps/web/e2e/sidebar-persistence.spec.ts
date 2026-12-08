import { expect } from '@playwright/test';
import { test } from './utils/test';
import { waitForAuthenticated } from './utils/auth';
import en from '@repo/product-config/src/i18n/en.json' with { type: 'json' };
import { THREAD_LIST_COOKIE_NAME } from '../src/lib/components/authenticated/thread-list-state.js';

// Guards the sidebar_state cookie round-trip: the provider writes the cookie on
// toggle, hooks.server.ts reads it into locals, and the root layout forwards it
// to Sidebar.Provider so SSR paints the correct state. Before the read side
// existed the shell always came back expanded and reflowed full-width on reload.
test.describe('Authenticated sidebar collapse persistence', () => {
	test('collapsed state survives a reload', async ({ page }) => {
		await page.goto('/app');
		await waitForAuthenticated(page);

		// Desktop sidebar root carries data-state; the mobile sheet variant does not.
		const sidebar = page.locator('[data-slot="sidebar"][data-state]');
		const trigger = page.locator('[data-sidebar="trigger"]');

		// Default is expanded.
		await expect(sidebar).toHaveAttribute('data-state', 'expanded');

		// Collapse it and confirm the choice was persisted to the cookie the
		// server reads on the next request.
		await trigger.click();
		await expect(sidebar).toHaveAttribute('data-state', 'collapsed');
		const cookie = (await page.context().cookies()).find((c) => c.name === 'sidebar_state');
		expect(cookie?.value).toBe('false');

		// Reload: the server reads the cookie and renders the collapsed shell, so
		// the first paint is already collapsed (no client-side correction flash).
		// The check runs once the reloaded shell is back, so it proves the persisted
		// state, not the first paint.
		await page.reload();
		await waitForAuthenticated(page);
		await expect(sidebar).toHaveAttribute('data-state', 'collapsed');

		// Round-trips the other way too: re-expand, reload, still expanded.
		await trigger.click();
		await expect(sidebar).toHaveAttribute('data-state', 'expanded');
		await page.reload();
		await waitForAuthenticated(page);
		await expect(sidebar).toHaveAttribute('data-state', 'expanded');
	});
});

// Cheaper layers rejected because: the open state crosses the request cookie,
// the server hook, the root layout data and the rendered sidebar, and only a
// signed-in page with JavaScript off shows the server HTML a user sees before
// hydration.
test.describe('Conversation list open state without JavaScript', () => {
	test.use({ javaScriptEnabled: false });

	test('the server renders the list in its saved state', async ({ page, context, baseURL }) => {
		const toggle = page.getByRole('button', { name: en.aria.toggle_threads });

		await page.goto('/en/app');
		await expect(toggle).toHaveAttribute('aria-expanded', 'true');

		await context.addCookies([{ name: THREAD_LIST_COOKIE_NAME, value: 'false', url: baseURL! }]);
		await page.reload();
		await expect(toggle).toHaveAttribute('aria-expanded', 'false');
	});
});
