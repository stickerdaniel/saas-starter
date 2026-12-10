import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type * as Svelte from 'svelte';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../node_modules/svelte/src/index-client.js')
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));
vi.mock('$app/state', () => ({ page: { params: { lang: 'de' } } }));

import HeroFiveHarness from './test-fixtures/HeroFiveHarness.svelte';

let component: ReturnType<typeof mount> | undefined;

beforeEach(() => {
	vi.stubGlobal('matchMedia', () => ({
		matches: true,
		addEventListener() {},
		removeEventListener() {}
	}));
	vi.stubGlobal('requestIdleCallback', (callback: () => void) => setTimeout(callback));
	vi.stubGlobal('cancelIdleCallback', (id: number) => clearTimeout(id));
	for (const observer of ['IntersectionObserver', 'ResizeObserver']) {
		vi.stubGlobal(
			observer,
			class {
				observe() {}
				unobserve() {}
				disconnect() {}
			}
		);
	}
	Object.defineProperty(SVGElement.prototype, 'getComputedTextLength', {
		configurable: true,
		value: () => 0
	});
});

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	vi.unstubAllGlobals();
	Reflect.deleteProperty(SVGElement.prototype, 'getComputedTextLength');
	document.body.replaceChildren();
});

async function heroLinks(gettingStartedPath: string | undefined) {
	component = mount(HeroFiveHarness, { target: document.body, props: { gettingStartedPath } });
	flushSync();
	const links = () =>
		[...document.querySelectorAll('a')].map((link) => ({
			label: link.textContent?.trim(),
			href: link.getAttribute('href')
		}));
	await vi.waitFor(() => expect(links().length).toBeGreaterThan(0));
	return links();
}

const liveChat = {
	label: 'Try the live chat',
	href: '/de/signup?redirectTo=%2Fde%2Fapp%2Fcommunity-chat'
};

it('opens the Getting started docs first and the live chat sign-up second', async () => {
	expect(await heroLinks('/docs/getting-started')).toEqual([
		{ label: 'Read the docs', href: '/de/docs/getting-started' },
		liveChat
	]);
});

it('opens only the live chat sign-up when the deployment publishes no Getting started page', async () => {
	expect(await heroLinks(undefined)).toEqual([liveChat]);
});
