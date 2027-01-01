import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type * as Svelte from 'svelte';

const state = vi.hoisted(() => ({
	signedIn: false,
	lang: 'en',
	openPortal: vi.fn(async () => {})
}));

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));
vi.mock('$app/env', () => ({ browser: true, dev: false }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/paths', () => ({ resolve: (path: string) => path }));
vi.mock('$app/state', () => ({
	page: {
		get params() {
			return { lang: state.lang };
		}
	}
}));
vi.mock('#lib/auth/account-auth.svelte.ts', () => ({
	useAuth: () => ({ isAuthenticated: state.signedIn, isLoading: false })
}));
vi.mock('#lib/components/billing/billing-portal.svelte.ts', () => ({
	useBillingPortal: () => ({ isUsable: true, isLoading: false, open: state.openPortal })
}));
vi.mock('convex-svelte', () => ({ useQuery: vi.fn(() => ({ data: null })) }));
vi.mock('@repo/ui/src/hooks/use-haptic.svelte.ts', () => ({ haptic: { trigger: vi.fn() } }));
vi.mock('#lib/docs/publication.js', () => ({ docsPublished: true }));

import { goto } from '$app/navigation';
import SearchHost from './test-fixtures/SearchHost.svelte';
import './command-menu.svelte';

const docs = [
	{
		slug: 'accounts',
		title: 'Password rules',
		sections: [{ id: 'billing', heading: 'Billing', text: 'passkey invoice rechnung' }]
	},
	{ slug: 'billing', title: 'Billing', sections: [] }
];

let component: ReturnType<typeof mount> | undefined;

async function openMenu(setup: { signedIn: boolean; lang?: 'en' | 'de' }) {
	state.signedIn = setup.signedIn;
	state.lang = setup.lang ?? 'en';
	component = mount(SearchHost, { target: document.body, props: { language: state.lang } });
	flushSync();
	document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));
	flushSync();
	await vi.waitFor(() => expect(rows().join()).toContain('Password rules'), { timeout: 10_000 });
}

function items() {
	return [...document.querySelectorAll<HTMLElement>('[role="dialog"] [data-command-item]')];
}

function rows() {
	return items().map((item) => item.textContent?.trim());
}

async function search(text: string) {
	const input = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
	input.value = text;
	input.dispatchEvent(new Event('input', { bubbles: true }));
	flushSync();
	await new Promise((resolve) => setTimeout(resolve));
	flushSync();
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json(docs))
	);
	Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
		configurable: true,
		value: vi.fn()
	});
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		}
	);
});

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.replaceChildren();
	vi.unstubAllGlobals();
});

describe('the command menu', () => {
	it('shows only rows that match the current text', async () => {
		await openMenu({ signedIn: false });
		await search('billing');
		expect(rows()).toEqual(['Billing', 'Password rules Billing', 'Pricing']);

		await search('zzzz');
		expect(rows()).toEqual([]);
		expect(document.querySelector('[role="dialog"]')!.textContent).toContain('No results found.');

		await search('pricing');
		expect(rows()).toEqual(['Pricing']);
		expect(items()[0]!.getAttribute('aria-selected')).toBe('true');
		expect(document.querySelector('[role="dialog"]')!.textContent).not.toContain(
			'No results found.'
		);
	}, 15_000);

	it.each([
		['en', 'password', 'Password', '/en/app/settings?tab=password'],
		['en', 'passkey', 'Security', '/en/app/settings?tab=security'],
		['de', 'passwort ändern', 'Passwort', '/de/app/settings?tab=password'],
		['de', 'datenschutz', 'Konto', '/de/app/settings?tab=account'],
		['en', 'contrasena', 'Password', '/en/app/settings?tab=password'],
		['en', 'sécurité', 'Security', '/en/app/settings?tab=security']
	] as const)(
		'takes a member in %s from "%s" to %s',
		async (lang, text, label, href) => {
			await openMenu({ signedIn: true, lang });
			await search(text);
			expect(rows()[0]).toBe(label);
			items()[0]!.click();
			expect(goto).toHaveBeenCalledExactlyOnceWith(href);
		},
		15_000
	);

	it.each([
		['en', 'invoice', 'Billing'],
		['de', 'rechnung', 'Abrechnung']
	] as const)(
		'opens the billing portal for a member in %s who types "%s"',
		async (lang, text, label) => {
			await openMenu({ signedIn: true, lang });
			await search(text);
			expect(rows()[0]).toBe(label);
			items()[0]!.click();
			expect(state.openPortal).toHaveBeenCalledOnce();
		},
		15_000
	);

	it('offers a visitor no settings', async () => {
		await openMenu({ signedIn: false });
		await search('passkey');
		expect(rows()).toEqual(['Password rules Billing']);
	}, 15_000);
});
