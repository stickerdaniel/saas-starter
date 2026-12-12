import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type * as Svelte from 'svelte';
import en from '@repo/product-config/src/i18n/en.json';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('@tolgee/svelte', async () => {
	const { translation } =
		await import('../../../routes/[[lang]]/admin/support/test-fixtures/translation');
	return { getTranslate: () => ({ t: translation }) };
});
type Navigation = { from: { url: URL } | null; to: { url: URL } | null };
const navigation = vi.hoisted(() => ({ listeners: [] as Array<(navigation: Navigation) => void> }));
vi.mock('$app/navigation', () => ({
	afterNavigate: (listener: (navigation: Navigation) => void) => navigation.listeners.push(listener)
}));
vi.mock('$app/env', () => ({ browser: true }));
vi.mock('@repo/ui/src/hooks/is-mobile.svelte.ts', () => ({
	IsMobile: class {
		current = true;
	}
}));
vi.mock('./authenticated-sidebar.svelte', () => import('./test-fixtures/MobileSidebar.svelte'));
vi.mock('./authenticated-header.svelte', () => import('./test-fixtures/Empty.svelte'));
vi.mock('./auth-connection-fallback.svelte', () => import('./test-fixtures/Empty.svelte'));
vi.mock(
	'#lib/components/auth/sidebar-passkey-offer.svelte',
	() => import('./test-fixtures/Empty.svelte')
);
vi.mock('#lib/components/auth/passkey-enrollment.svelte.ts', () => ({
	PasskeyNudgeClaim: class {
		offer = null;
		state = 'none';
	}
}));

import { useDictionary } from '../../../routes/[[lang]]/admin/support/test-fixtures/translation';
import HouseIcon from '@lucide/svelte/icons/house';
import AuthenticatedLayout from './authenticated-layout.svelte';
import TourHoldLayout from './test-fixtures/TourHoldLayout.svelte';

let component: ReturnType<typeof mount> | undefined;

beforeEach(() => {
	useDictionary(en);
	navigation.listeners.length = 0;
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

const sheet = () => document.querySelector('[data-mobile="true"]');

function navigate(from: string | null, to: string) {
	const url = (path: string) => ({ url: new URL(path, 'https://app.test') });
	for (const listener of navigation.listeners) {
		listener({ from: from === null ? null : url(from), to: url(to) });
	}
	flushSync();
}

async function openSheet(holds?: boolean) {
	component =
		holds === undefined
			? mount(AuthenticatedLayout, {
					target: document.body,
					props: {
						sidebarConfig: {
							header: { icon: HouseIcon, href: '/en/app', title: 'App' },
							navItems: []
						},
						user: { name: 'Visitor', email: 'visitor@example.com' },
						routePrefix: 'app',
						rootLabel: 'App'
					}
				})
			: mount(TourHoldLayout, { target: document.body, props: { holds } });
	flushSync();
	expect(sheet()).toBeNull();

	window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', metaKey: true }));
	flushSync();
	await vi.waitFor(() => expect(sheet()?.getAttribute('data-state')).toBe('open'));
}

describe('authenticated layout on a phone', () => {
	it('closes the open sidebar sheet after a navigation', async () => {
		await openSheet();
		navigate('/en/app/ai-chat', '/en/app/ai-chat?thread=t1');
		await vi.waitFor(() => expect(sheet()).toBeNull());
	});

	it('keeps the sheet a tour holds through a same-path navigation', async () => {
		await openSheet(true);
		navigate('/en/app/ai-chat', '/en/app/ai-chat?thread=t1');
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(sheet()?.getAttribute('data-state')).toBe('open');
	});

	it('closes an unheld sheet on the first navigation of the page', async () => {
		await openSheet(false);
		navigate(null, '/en/app/community-chat');
		await vi.waitFor(() => expect(sheet()).toBeNull());
	});

	it('keeps a held sheet through the first navigation of the page', async () => {
		await openSheet(true);
		navigate(null, '/en/app/community-chat');
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(sheet()?.getAttribute('data-state')).toBe('open');
	});

	it('closes a held sheet when the pathname changes', async () => {
		await openSheet(true);
		navigate('/en/app/ai-chat', '/en/app/community-chat');
		await vi.waitFor(() => expect(sheet()).toBeNull());
	});
});
