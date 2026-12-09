import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type * as Svelte from 'svelte';
import type { AnalyticsState } from '#lib/analytics/controller.js';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));
vi.mock('$app/env', () => ({ browser: true }));
vi.mock('$app/state', () => ({ page: { params: { lang: 'en' } } }));
vi.mock('@tolgee/svelte', async () => {
	const { readable } = await import('svelte/store');
	const { default: T } = await import('../test-fixtures/Passthrough.svelte');
	return { T, getTranslate: () => ({ t: readable((key: string) => key) }) };
});

import { resolveAnalyticsConfig } from '#lib/analytics/config.js';
import { AnalyticsPreferences } from '#lib/analytics/preferences.svelte.ts';
import { consentWant } from './analytics-consent-banner.svelte';
import ConsentEscapeHarness from '../test-fixtures/ConsentEscapeHarness.svelte';
import LowerClaim from '../test-fixtures/LowerClaim.svelte';

let component: ReturnType<typeof mount> | undefined;

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	document.body.replaceChildren();
});

function mountBanner(state: AnalyticsState) {
	vi.stubGlobal(
		'matchMedia',
		vi.fn(() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
	);
	const preferences = new AnalyticsPreferences({
		enabled: true,
		apiKey: 'phc_test',
		apiHost: 'https://analytics.example.com',
		uiHost: undefined
	});
	preferences.state = state;
	component = mount(ConsentEscapeHarness, { target: document.body, props: { preferences } });
	flushSync();
	return preferences;
}

function pressEscape(state: AnalyticsState) {
	const preferences = mountBanner(state);
	const close = vi.spyOn(preferences, 'close');
	const later: boolean[] = [];
	const listener = (event: KeyboardEvent) => later.push(event.defaultPrevented);
	window.addEventListener('keydown', listener);
	window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
	window.removeEventListener('keydown', listener);
	return { closed: close.mock.calls.length > 0, later };
}

describe('consent banner on a page without other interruptions', () => {
	it('shows on load for an unanswered choice', () => {
		mountBanner({ enabled: true, status: 'pending', bannerOpen: true });
		expect(document.querySelector('[data-testid="analytics-consent-banner"]')).not.toBeNull();
	});
});

describe('consent banner handoff to a lower interruption', () => {
	it('shows the lower interruption only after the banner has faded out', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		Object.defineProperty(Element.prototype, 'animate', {
			configurable: true,
			value(_frames: Keyframe[], options: KeyframeAnimationOptions) {
				const animation = { onfinish: null as (() => void) | null, cancel: () => {} };
				setTimeout(() => animation.onfinish?.(), Number(options.duration));
				return animation;
			}
		});
		const preferences = mountBanner({ enabled: true, status: 'pending', bannerOpen: true });
		const lower = mount(LowerClaim, { target: document.body });
		const shown = () => ({
			banner: document.querySelector('[data-testid="analytics-consent-banner"]') !== null,
			lower: document.querySelector('[data-testid="lower-interruption"]') !== null
		});
		try {
			flushSync();
			expect(shown()).toEqual({ banner: true, lower: false });
			preferences.state = { enabled: true, status: 'denied', bannerOpen: false };
			flushSync();
			expect(shown()).toEqual({ banner: true, lower: false });
			await vi.advanceTimersByTimeAsync(150);
			flushSync();
			expect(shown()).toEqual({ banner: true, lower: false });
			await vi.advanceTimersByTimeAsync(100);
			flushSync();
			expect(shown()).toEqual({ banner: false, lower: true });
		} finally {
			await unmount(lower);
			vi.useRealTimers();
			Reflect.deleteProperty(Element.prototype, 'animate');
		}
	});
});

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

const configured = resolveAnalyticsConfig(
	{ apiKey: 'phc_test', apiHost: 'https://analytics.example.com', allowedHosts: 'app.test' },
	'app.test'
);

describe('consent banner as an interruption', () => {
	it('holds no one back when analytics is off, an invalid host included', () => {
		const invalidHost = resolveAnalyticsConfig(
			{ apiKey: 'phc_test', apiHost: 'not a host', allowedHosts: 'app.test' },
			'app.test'
		);
		expect(invalidHost).toMatchObject({ enabled: false, reason: 'invalid_host' });
		expect(consentWant(invalidHost, { status: 'pending', bannerOpen: false })).toBe('none');
	});

	it('steps aside on a granted or denied choice with the banner closed', () => {
		expect(configured.enabled).toBe(true);
		expect(consentWant(configured, { status: 'denied', bannerOpen: false })).toBe('none');
		expect(consentWant(configured, { status: 'granted', bannerOpen: false })).toBe('none');
	});

	it('holds lower interruptions while the choice is unread and shows an open banner', () => {
		expect(consentWant(configured, { status: 'pending', bannerOpen: false })).toBe('pending');
		expect(consentWant(configured, { status: 'pending', bannerOpen: true })).toBe('show');
		expect(consentWant(configured, { status: 'denied', bannerOpen: true })).toBe('show');
	});
});
