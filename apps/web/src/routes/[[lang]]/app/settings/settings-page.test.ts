import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import type * as Svelte from 'svelte';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));

const config = vi.hoisted(() => ({ collaboration: false }));
const chunk = vi.hoisted(() => ({ fails: false }));
const location = vi.hoisted(() => ({ url: new URL('https://example.com/en/app/settings') }));

vi.mock('@repo/product-config/src/config/organizations.ts', () => ({
	ORGANIZATION_CONFIG: config
}));
vi.mock('$app/state', () => ({
	page: {
		get url() {
			return location.url;
		},
		data: { lang: 'en' },
		params: { lang: 'en' }
	}
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/paths', () => ({ resolve: (path: string) => path }));

const stub = vi.hoisted(() => async () => ({
	default: (await import('./test-fixtures/TabStub.svelte')).default
}));
vi.mock('#lib/components/SEOHead.svelte', stub);
vi.mock('./account-settings.svelte', stub);
vi.mock('./password-settings.svelte', stub);
vi.mock('./email-settings.svelte', stub);
vi.mock('./security-settings.svelte', stub);
vi.mock('./devices-settings.svelte', stub);
vi.mock('./privacy-settings.svelte', stub);
vi.mock('./connected-apps-settings.svelte', stub);
vi.mock('./organization-settings.svelte', async () => {
	if (chunk.fails) throw new Error('chunk missing');
	return { default: (await import('./test-fixtures/OrganizationStub.svelte')).default };
});

import SettingsPageHarness from './test-fixtures/SettingsPageHarness.svelte';

let component: ReturnType<typeof mount> | undefined;

beforeEach(() => {
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		}
	);
	Element.prototype.scrollIntoView = () => {};
});

async function render(search = '') {
	location.url = new URL(`https://example.com/en/app/settings${search}`);
	component = mount(SettingsPageHarness, { target: document.body });
	await tick();
	await vi.waitFor(() => expect(document.querySelector('[role="tab"]')).not.toBeNull());
}

const tabs = () =>
	Array.from(document.querySelectorAll('[role="tab"]')).map((tab) => tab.textContent?.trim());
const selected = () =>
	document.querySelector('[role="tab"][aria-selected="true"]')?.textContent?.trim();
const organizationShown = () => document.querySelector('[data-testid="organization-tab"]') !== null;

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.replaceChildren();
	config.collaboration = false;
	vi.unstubAllGlobals();
});

describe('the settings tabs', () => {
	it('shows the load failure when the Organization chunk does not load', async () => {
		config.collaboration = true;
		chunk.fails = true;
		await render('?tab=organization');

		await vi.waitFor(() =>
			expect(document.querySelector('[role="alert"]')?.textContent).toContain(
				'The organization could not be loaded.'
			)
		);
		expect(organizationShown()).toBe(false);
		chunk.fails = false;
	});

	it('has no Organization tab while collaboration is off and falls back to Account', async () => {
		await render('?tab=organization');

		expect(tabs()).toEqual(['Account', 'Password', 'Email', 'Security', 'Apps']);
		expect(selected()).toBe('Account');
		expect(organizationShown()).toBe(false);
	});

	it('adds the Organization tab with collaboration and mounts it only while selected', async () => {
		config.collaboration = true;
		await render();

		expect(tabs()).toEqual(['Account', 'Password', 'Email', 'Security', 'Apps', 'Organization']);
		expect(organizationShown()).toBe(false);

		await unmount(component!);
		await render('?tab=organization');
		expect(selected()).toBe('Organization');
		await vi.waitFor(() => expect(organizationShown()).toBe(true));
	});
});
