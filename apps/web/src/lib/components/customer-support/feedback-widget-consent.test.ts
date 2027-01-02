import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type * as Svelte from 'svelte';
import type * as SvelteReactivity from 'svelte/reactivity';
import type * as ConvexSvelte from 'convex-svelte';
import type { ConvexClient } from 'convex/browser';
import type { ChatUIContext } from '#lib/chat/index.js';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('svelte/reactivity', () =>
	vi.importActual<typeof SvelteReactivity>(
		'../../../../node_modules/svelte/src/reactivity/index-client.js'
	)
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));
vi.mock('$app/env', () => ({ browser: true }));
vi.mock('$app/state', () => ({ page: { params: { lang: 'en' } } }));
vi.mock('#lib/auth-client.js', () => ({
	authClient: { useSession: () => ({ subscribe: () => () => {} }) }
}));
vi.mock('#lib/chat/index.js', () => ({
	ChatRoot: () => {},
	ChatMessages: () => {},
	ChatInput: () => {}
}));
vi.mock('./threads-overview.svelte', () => ({ default: () => {} }));
vi.mock('convex-svelte', async (importOriginal) => ({
	...(await importOriginal<typeof ConvexSvelte>()),
	useQuery: () => ({ data: undefined })
}));

const queries = new Set<{ query: string; matches: boolean; target: EventTarget }>();
let width = 0;

function matches(query: string): boolean {
	const limit = /^\((?:width < ([\d.]+)rem|max-width: ([\d.]+)px)\)$/.exec(query);
	if (!limit) return false;
	return limit[1] ? width < Number(limit[1]) * 16 : width <= Number(limit[2]);
}

vi.stubGlobal('matchMedia', (query: string) => {
	const target = new EventTarget();
	const list = Object.assign(target, { query, matches: matches(query), target });
	queries.add(list);
	return list;
});

function resize(next: number) {
	width = next;
	for (const list of queries) {
		const now = matches(list.query);
		if (now === list.matches) continue;
		list.matches = now;
		list.target.dispatchEvent(new Event('change'));
	}
	flushSync();
}

const { default: ChatTestProvider } =
	await import('#lib/chat/ui/test-fixtures/ChatTestProvider.svelte');
const { default: FeedbackWidget } = await import('./feedback-widget.svelte');
const { SupportContext } = await import('./support-context.svelte.ts');
const { AnalyticsPreferences } = await import('#lib/analytics/preferences.svelte.ts');
const { default: ConsentBanner } = await import('../test-fixtures/ConsentEscapeHarness.svelte');
const { default: PasskeyOffer } = await import('../test-fixtures/LowerClaim.svelte');

const client = {} as ConvexClient;
const mounted = new Set<ReturnType<typeof mount>>();

function keep(component: ReturnType<typeof mount>) {
	mounted.add(component);
	flushSync();
	return async () => {
		mounted.delete(component);
		await unmount(component);
		flushSync();
	};
}

function visitPage() {
	const preferences = new AnalyticsPreferences({
		enabled: true,
		apiKey: 'phc_test',
		apiHost: 'https://analytics.example.com',
		uiHost: undefined
	});
	preferences.state = { enabled: true, status: 'pending', bannerOpen: true };
	keep(
		mount(ChatTestProvider<{ preferences: typeof preferences }>, {
			target: document.body,
			props: { client, content: ConsentBanner, contentProps: { preferences } }
		})
	);
	return preferences;
}

function openChat() {
	return keep(
		mount(ChatTestProvider<{ chatUIContext: ChatUIContext }>, {
			target: document.body,
			props: {
				client,
				content: FeedbackWidget,
				supportThread: new SupportContext(() => false),
				contentProps: {
					chatUIContext: {
						displayMessages: [],
						discardAttachments() {}
					} as unknown as ChatUIContext
				}
			}
		})
	);
}

const shown = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) !== null;
const bannerShown = () => shown('analytics-consent-banner');

beforeEach(() => {
	Object.defineProperty(Element.prototype, 'animate', {
		configurable: true,
		value() {
			const animation = { onfinish: null as (() => void) | null, cancel: () => {} };
			queueMicrotask(() => animation.onfinish?.());
			return animation;
		}
	});
});

afterEach(async () => {
	for (const component of mounted) await unmount(component);
	mounted.clear();
	queries.clear();
	Reflect.deleteProperty(Element.prototype, 'animate');
	document.body.replaceChildren();
});

describe('consent banner beside the open support chat', () => {
	it.each([360, 700, 767, 768, 833])(
		'gives way at %i px and returns with the choice still open',
		async (viewport) => {
			resize(viewport);
			const preferences = visitPage();
			expect(bannerShown()).toBe(true);
			const closeChat = openChat();
			expect(bannerShown()).toBe(false);
			await closeChat();
			expect(bannerShown()).toBe(true);
			expect(preferences.state.status).toBe('pending');
		}
	);

	it.each([864, 1280])('stays at %i px, where both fit', (viewport) => {
		resize(viewport);
		visitPage();
		openChat();
		expect(bannerShown()).toBe(true);
	});

	it('follows a window that shrinks and grows while the chat is open', () => {
		resize(1280);
		visitPage();
		openChat();
		resize(390);
		expect(bannerShown()).toBe(false);
		resize(1280);
		expect(bannerShown()).toBe(true);
	});
});

describe('passkey offer behind the open support chat', () => {
	it('waits until the chat leaves room', async () => {
		resize(390);
		const closeChat = openChat();
		keep(mount(PasskeyOffer, { target: document.body }));
		expect(shown('lower-interruption')).toBe(false);
		await closeChat();
		expect(shown('lower-interruption')).toBe(true);
	});
});
