import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type * as Svelte from 'svelte';
import type { AnalyticsState } from '#lib/analytics/controller.js';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));
vi.mock('$app/state', () => ({ page: { params: { lang: 'en' } } }));
vi.mock('@tolgee/svelte', async () => {
	const { readable } = await import('svelte/store');
	const { default: T } = await import('../test-fixtures/Passthrough.svelte');
	return { T, getTranslate: () => ({ t: readable((key: string) => key) }) };
});

import { AnalyticsPreferences } from '#lib/analytics/preferences.svelte.ts';
import ConsentEscapeHarness from '../test-fixtures/ConsentEscapeHarness.svelte';

let component: ReturnType<typeof mount> | undefined;

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	document.body.replaceChildren();
});

function pressEscape(state: AnalyticsState) {
	vi.stubGlobal(
		'matchMedia',
		vi.fn(() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
	);
	const preferences = new AnalyticsPreferences({
		enabled: true,
		apiKey: 'phc_test',
		apiHost: 'https://eu.i.posthog.com',
		uiHost: undefined
	});
	preferences.state = state;
	const close = vi.spyOn(preferences, 'close');
	component = mount(ConsentEscapeHarness, { target: document.body, props: { preferences } });
	flushSync();
	const later: boolean[] = [];
	const listener = (event: KeyboardEvent) => later.push(event.defaultPrevented);
	window.addEventListener('keydown', listener);
	window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
	window.removeEventListener('keydown', listener);
	return { closed: close.mock.calls.length > 0, later };
}

describe('Escape on the consent banner', () => {
	it('closes a reopened banner and keeps the Escape from later listeners', () => {
		expect(pressEscape({ enabled: true, status: 'granted', bannerOpen: true })).toEqual({
			closed: true,
			later: [true]
		});
	});

	it('leaves a first-visit banner open and the Escape to later listeners', () => {
		expect(pressEscape({ enabled: true, status: 'pending', bannerOpen: true })).toEqual({
			closed: false,
			later: [false]
		});
	});
});
