import { afterEach, expect, it, vi } from 'vitest';
import type { ConvexClient } from 'convex/browser';
import { mount, tick, unmount } from 'svelte';
import type * as Svelte from 'svelte';
import en from '@repo/product-config/src/i18n/en.json';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));
const state = vi.hoisted(() => ({
	page: {
		params: { lang: 'en' },
		data: { lang: 'en' },
		url: new URL('https://example.com/en/email-change')
	}
}));
vi.mock('$app/state', () => state);

import ChatTestProvider from '#lib/chat/ui/test-fixtures/ChatTestProvider.svelte';
import EmailChange from './+page.svelte';

let component: ReturnType<typeof mount> | undefined;

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.replaceChildren();
});

const texts = en.auth.email_change;

it.each([
	['', texts.approved],
	['?changed=true', texts.changed],
	['?error=TOKEN_EXPIRED', texts.failed],
	['?changed=true&error=INVALID_TOKEN', texts.failed]
])('tells the reader of %j how the change stands', async (search, expected) => {
	state.page.url = new URL(`https://example.com/en/email-change${search}`);
	component = mount(ChatTestProvider, {
		target: document.body,
		props: {
			client: {} as ConvexClient,
			content: EmailChange as unknown as Svelte.Component,
			contentProps: {}
		}
	});
	await tick();

	expect(document.querySelector('h1')?.textContent?.trim()).toBe(expected.title);
	expect(document.body.textContent).toContain(expected.description);
	expect(document.querySelector('a[href$="/en/app/settings?tab=email"]')).not.toBeNull();
});
