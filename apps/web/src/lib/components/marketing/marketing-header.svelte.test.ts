import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type * as Svelte from 'svelte';
import { TolgeeCore, GlobalContextPlugin } from '@tolgee/svelte';
import { FormatIcu } from '@tolgee/format-icu';
import MarketingHeader from './marketing-header.svelte';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));
const page = vi.hoisted(() => ({
	url: new URL('https://example.com/en'),
	params: { lang: 'en' },
	route: { id: '/[[lang]]/(marketing)' },
	data: {}
}));
vi.mock('$app/state', () => ({ page }));
vi.mock('$app/paths', () => ({ resolve: (path: string) => path }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('#lib/auth/account-auth.svelte.ts', () => ({
	useAuth: () => ({ isAuthenticated: false, isLoading: false })
}));
vi.mock('#lib/auth-client.js', () => ({
	authClient: {
		useSession: () => ({
			subscribe(run: (session: { isPending: boolean }) => void) {
				run({ isPending: false });
				return () => {};
			}
		})
	}
}));
vi.mock('#lib/hooks/use-impersonation.svelte.ts', () => ({
	impersonationContext: { get: () => ({ isImpersonating: false, canSignOut: true }) }
}));
vi.mock('#lib/components/global-search/command-trigger.svelte', () => ({ default() {} }));
vi.mock('#lib/components/LanguageSwitcher.svelte', () => ({ default() {} }));
vi.mock('@repo/ui/src/components/ui/light-switch/light-switch.svelte', () => ({ default() {} }));

let component: ReturnType<typeof mount> | undefined;

beforeAll(async () => {
	await TolgeeCore()
		.use(FormatIcu())
		.use(GlobalContextPlugin())
		.init({ language: 'en', staticData: { en: {} } })
		.run();
});

afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.replaceChildren();
});

function tap(target: Element) {
	for (const type of ['pointerdown', 'pointerup', 'click']) {
		target.dispatchEvent(
			new PointerEvent(type, { pointerType: 'touch', bubbles: true, cancelable: true })
		);
	}
	flushSync();
}

it('closes the mobile menu on a tap outside, a second tap and Escape', () => {
	document.body.innerHTML = '<div id="header"></div><main><p>Page text</p></main>';
	component = mount(MarketingHeader, { target: document.querySelector('#header')! });
	flushSync();
	const button = document.querySelector('button[aria-controls="marketing-mobile-menu"]')!;
	const panel = () => document.getElementById('marketing-mobile-menu');

	tap(button);
	tap(panel()!.querySelector('ul')!);
	expect(panel()).not.toBeNull();
	tap(document.querySelector('main p')!);
	expect(panel()).toBeNull();

	tap(button);
	expect(panel()).not.toBeNull();
	tap(button);
	expect(panel()).toBeNull();

	tap(button);
	document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	flushSync();
	expect(panel()).toBeNull();
	expect(document.activeElement).toBe(button);
});

it.each([
	['/en', '/en/'],
	['/en/', '/en/'],
	['/en/pricing', '/en/pricing'],
	['/en/about', undefined]
])('marks the current page of %s in both menus', (pathname, current) => {
	page.url = new URL(pathname, 'https://example.com');
	component = mount(MarketingHeader, { target: document.body });
	flushSync();
	tap(document.querySelector('button[aria-controls="marketing-mobile-menu"]')!);
	const currentLinks = (menu: string) =>
		[...document.querySelectorAll(`${menu} a[aria-current="page"]`)].map((link) =>
			link.getAttribute('href')
		);

	const expected = current ? [current] : [];
	expect(currentLinks('nav')).toEqual(expected);
	expect(currentLinks('#marketing-mobile-menu')).toEqual(expected);
});
