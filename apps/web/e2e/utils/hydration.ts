import { expect, type Page } from '@playwright/test';

/**
 * Waits until the page reacts to clicks. `page.goto` resolves on the load event,
 * which can arrive before the handlers exist. The root layout sets the mark in
 * its first afterNavigate, after every layout and page component has mounted.
 */
export async function waitForHydration(page: Page, timeout = 30_000) {
	await expect(page.locator('html[data-hydrated]')).toBeAttached({ timeout });
}
