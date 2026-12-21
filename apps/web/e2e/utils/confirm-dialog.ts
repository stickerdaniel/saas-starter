import { expect, type Locator, type Page } from '@playwright/test';

const MUTATION_AND_QUERY_RERUN_BUDGET_MS = 30_000;

export async function confirmUntilVisible(page: Page, outcome: Locator) {
	const confirm = page.getByTestId('confirm-dialog-confirm');
	await confirm.click();
	await expect(outcome).toBeVisible({ timeout: MUTATION_AND_QUERY_RERUN_BUDGET_MS });
	await expect(confirm).toHaveCount(0);
}
