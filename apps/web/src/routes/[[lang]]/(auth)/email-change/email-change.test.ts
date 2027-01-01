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

const commit = vi.hoisted(() => vi.fn());
vi.mock('#lib/auth-client.js', () => ({ authClient: { $fetch: commit } }));

import ChatTestProvider from '#lib/chat/ui/test-fixtures/ChatTestProvider.svelte';
import EmailChange from './+page.svelte';

let component: ReturnType<typeof mount> | undefined;

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	commit.mockReset();
	document.body.replaceChildren();
});

const texts = en.auth.email_change;

const open = async (search: string) => {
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
};
const title = () => document.querySelector('h1')?.textContent?.trim();
const button = () => document.querySelector('button');
const settings = () => document.querySelector('a[href$="/en/app/settings?tab=email"]');

it.each([
	['approval', texts.approval, texts.approved],
	['confirmation', texts.confirmation, texts.changed]
])('carries out the %s only on the button', async (step, before, after) => {
	commit.mockResolvedValue({ data: { status: true, step }, error: null });
	await open(`?step=${step}&token=abc.def`);

	expect(title()).toBe(before.title);
	expect(button()?.textContent?.trim()).toBe(before.button);
	expect(commit).not.toHaveBeenCalled();

	button()?.click();
	await vi.waitFor(() => expect(title()).toBe(after.title));
	expect(commit).toHaveBeenCalledExactlyOnceWith('/change-email/commit', {
		method: 'POST',
		body: { token: 'abc.def' }
	});
	expect(document.body.textContent).toContain(after.description);
	expect(button()).toBeNull();
	expect(settings()).not.toBeNull();
});

it.each([
	['INVALID_TOKEN', texts.failed],
	['USER_ALREADY_EXISTS', texts.taken]
])('ends on %s', async (code, expected) => {
	commit.mockResolvedValue({ data: null, error: { code, status: 400 } });
	await open('?step=confirmation&token=abc.def');
	button()?.click();

	await vi.waitFor(() => expect(title()).toBe(expected.title));
	expect(document.body.textContent).toContain(expected.description);
	expect(button()).toBeNull();
});

it.each([
	[
		'another account is signed in',
		texts.other_account,
		() => Promise.resolve({ data: null, error: { code: 'OTHER_ACCOUNT', status: 400 } })
	],
	[
		'the mail could not be sent',
		texts.not_sent,
		() => Promise.resolve({ data: null, error: { status: 500 } })
	],
	['the network is gone', texts.not_sent, () => Promise.reject(new TypeError('offline'))]
])('says so and keeps the button when %s', async (_, message, answer) => {
	commit.mockImplementation(answer);
	await open('?step=approval&token=abc.def');
	button()?.click();

	await vi.waitFor(() =>
		expect(document.querySelector('[role="alert"]')?.textContent?.trim()).toBe(message)
	);
	expect(title()).toBe(texts.approval.title);
	expect(button()?.disabled).toBe(false);
});

it('offers no button without a token', async () => {
	await open('');

	expect(title()).toBe(texts.failed.title);
	expect(button()).toBeNull();
	expect(settings()).not.toBeNull();
});
