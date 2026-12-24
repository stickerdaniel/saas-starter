import { expect } from '@playwright/test';
import { ConvexHttpClient } from 'convex/browser';
import { makeFunctionReference } from 'convex/server';
import { resolveConvexUrl } from './utils/convex-url';
import { test } from './utils/test';

// Cheaper layers rejected because: convex-test runs internal functions for any caller, so only a
// deployed backend refuses one. No page opens.
test('no client can call the command that closes a ticket', async ({ page }) => {
	const response = await page.request.get('/api/auth/convex/token');
	expect(response.ok()).toBe(true);
	const { token } = (await response.json()) as { token: string };
	const admin = new ConvexHttpClient(resolveConvexUrl()!);
	admin.setAuth(token);
	await expect(
		admin.query(makeFunctionReference<'query'>('admin/support/queries:getAwaitingResponseCount'))
	).resolves.toEqual(expect.any(Number));

	const closeThread = makeFunctionReference<'mutation'>('admin/support/mutations:closeThread');
	const args = { threadId: 'thread_missing', reason: 'Fixed in the latest release' };
	for (const client of [new ConvexHttpClient(resolveConvexUrl()!), admin]) {
		await expect(client.mutation(closeThread, args)).rejects.toThrow(
			'Could not find public function'
		);
	}
});
