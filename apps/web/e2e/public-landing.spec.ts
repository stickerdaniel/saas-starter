import { expect } from '@playwright/test';
import en from '@repo/product-config/src/i18n/en.json' with { type: 'json' };
import { gettingStartedPath } from '../src/lib/docs/publication';
import { test } from './utils/test';

// Cheaper layers rejected because: the support widget loads its chunks in the
// browser after the landing renders. A request never runs them.
test('the support URL opens support on the landing', async ({ page }) => {
	await page.goto('/en?support=open');
	await expect(page.getByRole('button', { name: 'Close feedback' })).toBeVisible({
		timeout: 30_000
	});
});

test('the hero buttons link to pages the deployment serves', async ({ request }) => {
	const landing = await (await request.get('/en')).text();
	const hrefOf = (label: string) =>
		new RegExp(`<a\\b[^>]*\\bhref="([^"]+)"[^>]*>(?:(?!</a>)[\\s\\S])*${label}`).exec(landing)?.[1];
	const docs = hrefOf(en.hero.cta);
	const liveChat = hrefOf(en.hero.cta_live_chat);

	expect(docs).toBe(gettingStartedPath && `/en${gettingStartedPath}`);
	expect(liveChat).toBe('/en/signup?redirectTo=%2Fen%2Fapp%2Fcommunity-chat');
	for (const href of [docs, liveChat]) {
		if (href) expect((await request.get(href)).status()).toBe(200);
	}
});

// Cheaper layers rejected because: on the server, resolve() returns relative
// paths. A component test runs the browser version, which returns absolute ones.
test('the server HTML marks the current page in the menu', async ({ request }) => {
	for (const [path, label] of [
		['/en', en.nav.home],
		['/en/pricing', en.nav.pricing]
	] as const) {
		const html = await (await request.get(path)).text();
		const marked = [...html.matchAll(/<a\b[^>]*\baria-current="page"[^>]*>([\s\S]*?)<\/a>/g)].map(
			([, content]) => content!.replace(/<[^>]*>/g, '').trim()
		);
		expect(marked).toEqual([label]);
	}
});
