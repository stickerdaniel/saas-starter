import { expect, type Page } from '@playwright/test';
import { guardClientErrors, test } from './utils/test';
import 'varlock/auto-load';
import { ConvexHttpClient } from 'convex/browser';
import { api } from '@repo/backend/convex/_generated/api.js';
import { resolveConvexUrl } from './utils/convex-url';
import { ownAnonymousSupportOwner, ownSupportThreads } from './utils/owned-test-data';
import { getPreviewBypass } from './utils/preview-bypass';
import { resolveSiteUrl } from './utils/site-url';
import { sessionUserId } from './utils/visitor-session';

const testSecret = process.env.AUTH_E2E_TEST_SECRET!;
const threadsPerCall = 25;
const legacyThreadCount = 105;

test.use({ storageState: { cookies: [], origins: [] } });

async function openWithLegacyId(page: Page, legacyUserId: string) {
	await page.addInitScript((id) => {
		localStorage.setItem('supportUserId', id);
	}, legacyUserId);
	await page.goto('/en');
	await expect
		.poll(() => page.evaluate(() => localStorage.getItem('supportUserId')), { timeout: 60000 })
		.toBe('null');
	const visitorId = await sessionUserId(page.request);
	expect(visitorId).not.toBeNull();
	return visitorId!;
}

test('a legacy support id moves its threads to the first visitor session only', async ({
	page,
	browser
}) => {
	const client = new ConvexHttpClient(resolveConvexUrl()!);
	const legacyUserId = `anon_${crypto.randomUUID()}`;
	ownAnonymousSupportOwner(legacyUserId);
	const threadIds: string[] = [];
	const threadsOf = async (userId: string) =>
		(
			await client.mutation(api.tests.getSupportThreadsByUserId, { secret: testSecret, userId })
		).filter((thread) => threadIds.includes(thread.threadId));

	try {
		for (let start = 0; start < legacyThreadCount; start += threadsPerCall) {
			const created = await client.mutation(api.tests.createAnonymousSupportThread, {
				secret: testSecret,
				anonymousUserId: legacyUserId,
				title: 'E2E Support Thread',
				pageUrl: '/en',
				count: Math.min(threadsPerCall, legacyThreadCount - start)
			});
			ownSupportThreads(created.threadIds);
			threadIds.push(...created.threadIds);
		}

		const visitorId = await openWithLegacyId(page, legacyUserId);
		expect(await threadsOf(visitorId)).toHaveLength(legacyThreadCount);
		expect(await threadsOf(legacyUserId)).toEqual([]);

		const replay = await guardClientErrors(
			await browser.newContext({
				baseURL: resolveSiteUrl(),
				storageState: { cookies: [], origins: [] },
				extraHTTPHeaders: getPreviewBypass().headers
			})
		);
		try {
			const replayVisitorId = await openWithLegacyId(await replay.newPage(), legacyUserId);
			expect(replayVisitorId).not.toBe(visitorId);
			expect(await threadsOf(replayVisitorId)).toEqual([]);
		} finally {
			await replay.close();
		}
		expect(await threadsOf(visitorId)).toHaveLength(legacyThreadCount);
	} finally {
		for (let start = 0; start < threadIds.length; start += threadsPerCall) {
			await client.mutation(api.tests.cleanupAnonymousSupportThreads, {
				secret: testSecret,
				threadIds: threadIds.slice(start, start + threadsPerCall)
			});
		}
	}
});

test('keeps a stored id that is no legacy support id', async ({ page }) => {
	await page.addInitScript(() => {
		localStorage.setItem('supportUserId', 'invalid-not-anon-prefix');
	});
	await page.goto('/en');
	await expect(page.getByRole('button', { name: /^Open feedback/ })).toBeVisible();

	expect(await page.evaluate(() => localStorage.getItem('supportUserId'))).toBe(
		'invalid-not-anon-prefix'
	);
	expect(await sessionUserId(page.request)).toBeNull();
});
