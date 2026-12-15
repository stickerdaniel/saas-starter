import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import type * as Svelte from 'svelte';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../node_modules/svelte/src/index-client.js')
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));

const mocks = vi.hoisted(() => ({
	page: { url: new URL('https://example.com/de') },
	goto: vi.fn()
}));

vi.mock('$app/state', () => ({ page: mocks.page }));
vi.mock('$app/navigation', () => ({ goto: mocks.goto }));
vi.mock('#lib/utils/i18n.js', () => ({ useLanguage: () => 'de' }));
vi.mock('#lib/auth-client.js', () => ({ updateUserWithLocale: vi.fn() }));
vi.mock('#lib/i18n/load-translations.js', () => ({ preloadTranslations: vi.fn() }));
vi.mock('@repo/ui/src/hooks/use-haptic.svelte.ts', () => ({ haptic: { trigger: vi.fn() } }));
vi.mock('#lib/auth/account-auth.svelte.ts', () => ({
	useAuth: () => ({ isAuthenticated: false, isLoading: false })
}));
vi.mock('@tolgee/svelte', async () => {
	const { readable } = await import('svelte/store');
	return { getTranslate: () => ({ t: readable((key: string) => key) }) };
});

import LanguageSwitcher from './LanguageSwitcher.svelte';

let component: ReturnType<typeof mount> | undefined;
let idle: Map<number, () => void>;

// Transforming the menu and Bits UI cold outlasts a waitFor, and under CPU load a
// hook's timeout. Vitest does not time the file's collection, so the chunk loads
// here. Holding the chunk later still goes through the mock.
await import('@repo/ui/src/components/ui/language-switcher/language-switcher.svelte');

beforeEach(() => {
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		}
	);
	idle = new Map();
	vi.stubGlobal('requestIdleCallback', (callback: () => void) => {
		const id = idle.size + 1;
		idle.set(id, callback);
		return id;
	});
	vi.stubGlobal('cancelIdleCallback', (id: number) => idle.delete(id));
	component = mount(LanguageSwitcher, { target: document.body });
	flushSync();
});

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.replaceChildren();
	vi.doUnmock('@repo/ui/src/components/ui/language-switcher/language-switcher.svelte');
	vi.unstubAllGlobals();
	mocks.goto.mockReset();
});

function trigger(): HTMLElement {
	return document.querySelector<HTMLElement>('[aria-haspopup="menu"]')!;
}

function menu(): HTMLElement | null {
	return document.querySelector<HTMLElement>('[role="menu"]');
}

/**
 * Holds the menu's chunk until the test releases it. `requested` and `loaded`
 * settle with the import, because resolving it goes through the Vitest server
 * and can outlast a `vi.waitFor` under load.
 */
function holdMenuChunk() {
	const gate = Promise.withResolvers<void>();
	const requested = Promise.withResolvers<void>();
	const loaded = Promise.withResolvers<void>();
	const chunk = {
		requests: 0,
		requested: requested.promise,
		loaded: loaded.promise,
		release: () => gate.resolve()
	};
	vi.doUnmock('@repo/ui/src/components/ui/language-switcher/language-switcher.svelte');
	vi.doMock(
		'@repo/ui/src/components/ui/language-switcher/language-switcher.svelte',
		async (importOriginal) => {
			chunk.requests += 1;
			requested.resolve();
			await gate.promise;
			const module = await importOriginal();
			loaded.resolve();
			return module;
		}
	);
	return chunk;
}

function press(key: string): void {
	trigger().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

async function settle(): Promise<void> {
	await vi.dynamicImportSettled();
	await tick();
}

describe('LanguageSwitcher', () => {
	it('loads the menu once when the page is idle', async () => {
		const chunk = holdMenuChunk();
		expect(chunk.requests).toBe(0);

		for (const callback of idle.values()) callback();
		await chunk.requested;
		trigger().dispatchEvent(
			new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 })
		);
		chunk.release();
		await chunk.loaded;

		await vi.waitFor(() => expect(menu()).not.toBeNull());
		await settle();
		expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
		expect(chunk.requests).toBe(1);
	});

	it('loads the menu again after a failed load', async () => {
		let failures = 0;
		vi.doUnmock('@repo/ui/src/components/ui/language-switcher/language-switcher.svelte');
		vi.doMock('@repo/ui/src/components/ui/language-switcher/language-switcher.svelte', () => {
			failures += 1;
			throw new Error('Failed to fetch dynamically imported module');
		});
		trigger().dispatchEvent(
			new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 })
		);
		await vi.waitFor(() => expect(failures).toBe(1));
		await settle();
		expect(menu()).toBeNull();

		const chunk = holdMenuChunk();
		trigger().dispatchEvent(new PointerEvent('pointerenter'));
		chunk.release();
		await chunk.loaded;
		await vi.waitFor(() =>
			expect(document.querySelector('[data-dropdown-menu-trigger]')).not.toBeNull()
		);
		await settle();
		expect(menu()).toBeNull();

		trigger().dispatchEvent(
			new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 })
		);
		await vi.waitFor(() => expect(menu()).not.toBeNull());
		await settle();
		expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
		expect(trigger().getAttribute('aria-expanded')).toBe('true');
	});

	it('drops an activation cancelled with Escape before the menu loads', async () => {
		const chunk = holdMenuChunk();
		trigger().focus();
		press('Enter');
		press('Escape');

		chunk.release();
		await chunk.loaded;
		await vi.waitFor(() =>
			expect(document.activeElement?.hasAttribute('data-dropdown-menu-trigger')).toBe(true)
		);
		await settle();
		expect(menu()).toBeNull();
	});

	it('drops an activation whose focus moved on before the menu loads', async () => {
		const other = document.createElement('button');
		document.body.append(other);
		const chunk = holdMenuChunk();
		trigger().focus();
		press('Enter');
		other.focus();

		chunk.release();
		await chunk.loaded;
		await vi.waitFor(() =>
			expect(document.querySelector('[data-dropdown-menu-trigger]')).not.toBeNull()
		);
		await settle();
		expect(menu()).toBeNull();
		expect(document.activeElement).toBe(other);
	});

	it('drops a mouse activation when a press lands elsewhere before the menu loads', async () => {
		const other = document.createElement('div');
		document.body.append(other);
		const chunk = holdMenuChunk();
		trigger().dispatchEvent(
			new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse' })
		);
		await chunk.requested;
		await tick();
		other.dispatchEvent(
			new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse' })
		);

		chunk.release();
		await chunk.loaded;
		await vi.waitFor(() =>
			expect(document.querySelector('[data-dropdown-menu-trigger]')).not.toBeNull()
		);
		await settle();
		expect(menu()).toBeNull();
	});

	it('drops a mouse activation cancelled with Escape before the menu loads', async () => {
		const chunk = holdMenuChunk();
		trigger().dispatchEvent(
			new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse' })
		);
		await chunk.requested;
		await tick();
		document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

		chunk.release();
		await chunk.loaded;
		await vi.waitFor(() =>
			expect(document.querySelector('[data-dropdown-menu-trigger]')).not.toBeNull()
		);
		await settle();
		expect(menu()).toBeNull();
		expect(document.activeElement).toBe(document.body);
	});

	it('opens a pointer retry after a failed keyboard activation like a pointer', async () => {
		vi.doUnmock('@repo/ui/src/components/ui/language-switcher/language-switcher.svelte');
		vi.doMock('@repo/ui/src/components/ui/language-switcher/language-switcher.svelte', () => {
			throw new Error('Failed to fetch dynamically imported module');
		});
		trigger().focus();
		press('Enter');
		await settle();
		expect(menu()).toBeNull();

		const chunk = holdMenuChunk();
		trigger().dispatchEvent(
			new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse' })
		);
		chunk.release();
		await chunk.loaded;

		await vi.waitFor(() => expect(menu()).not.toBeNull());
		await vi.waitFor(() => expect(document.activeElement).toBe(menu()));
		await settle();
		expect(document.activeElement).toBe(menu());
	});

	it('drops the idle load when it unmounts first', async () => {
		expect(idle.size).toBe(1);

		await unmount(component!);
		component = undefined;

		expect(idle.size).toBe(0);
	});

	it('opens on a click without a pointer that arrives before the menu loads', async () => {
		const chunk = holdMenuChunk();

		trigger().dispatchEvent(
			new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 })
		);
		await chunk.requested;
		expect(menu()).toBeNull();

		chunk.release();
		await chunk.loaded;
		await vi.waitFor(() => expect(menu()).not.toBeNull());
		await settle();
		expect(trigger().getAttribute('aria-expanded')).toBe('true');
		expect(menu()!.querySelectorAll('[role="menuitemradio"]').length).toBeGreaterThan(0);
	});

	it('leaves a pointer click to the press that started it', async () => {
		const chunk = holdMenuChunk();

		trigger().dispatchEvent(
			new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
		);
		await settle();
		expect(chunk.requests).toBe(0);

		trigger().dispatchEvent(
			new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse' })
		);
		trigger().dispatchEvent(
			new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
		);
		chunk.release();
		await chunk.loaded;
		await vi.waitFor(() => expect(menu()).not.toBeNull());
		await settle();
		expect(trigger().getAttribute('aria-expanded')).toBe('true');
	});

	// A query holds free text, which can look like route syntax.
	it.each(['?q=[draft]', '?q=https://x.io'])(
		'keeps the query %s when switching',
		async (search) => {
			mocks.page.url = new URL(`https://example.com/de/app/settings${search}`);
			trigger().dispatchEvent(
				new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 })
			);
			await settle();
			const english = await vi.waitFor(() => {
				const item = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
					(node) => node.textContent?.trim() === 'English'
				);
				expect(item).toBeDefined();
				return item!;
			});

			english.click();

			await vi.waitFor(() => expect(mocks.goto).toHaveBeenCalledWith(`/en/app/settings${search}`));
		}
	);
});
