import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Svelte from 'svelte';
import type { TourStatus } from './tours';
import type * as Interruptions from '#lib/interruptions.svelte.ts';

const factories = vi.hoisted(() => ({
	svelte: () =>
		vi.importActual<typeof Svelte>('../../../../node_modules/svelte/src/index-client.js'),
	authClient: async () => {
		const { readable } = await import('svelte/store');
		const data = { user: { id: 'ada', role: 'user' }, session: { id: 'session' } };
		return { authClient: { useSession: () => readable({ isPending: false, data }) } };
	},
	tolgee: async () => {
		const { readable } = await import('svelte/store');
		const { default: T } = await import('../test-fixtures/Passthrough.svelte');
		return { T, getTranslate: () => ({ t: readable((key: string) => key) }) };
	}
}));
vi.mock('svelte', factories.svelte);
vi.mock('#lib/auth-client.js', factories.authClient);
vi.mock('@tolgee/svelte', factories.tolgee);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));
vi.mock('$app/env', () => ({ browser: true }));
vi.mock('$app/state', () => ({ page: { params: { lang: 'en' } } }));
vi.mock('$app/navigation', () => ({ onNavigate: () => {} }));
vi.mock('@repo/ui/src/components/ui/sidebar/index.ts', () => ({
	useSidebar: () => ({ isMobile: false, open: true, openMobile: false })
}));
vi.mock('#lib/auth/account-auth.svelte.ts', () => ({
	useAuth: () => ({ isLoading: false, isAuthenticated: true })
}));

// Vitest times each test but not the file's collection. Transforming this graph cold
// takes seconds under CPU load, so the first page() must not be the one to do it.
await Promise.all([
	import('./tour-bridge.svelte'),
	import('../test-fixtures/ConsentEscapeHarness.svelte'),
	import('#lib/analytics/preferences.svelte.ts'),
	import('./tour-controller.svelte.ts'),
	import('./tours')
]);

const SHELL = `<div data-slot="sidebar-inner"><div data-sidebar="content"><a href="/c" data-testid="sidebar-nav-community-chat">Community</a><a href="/a" data-testid="sidebar-nav-ai-chat">AI</a></div><button id="user-menu-trigger">Ada</button></div>`;

let svelte: typeof Svelte;
const mounted: Array<ReturnType<typeof Svelte.mount>> = [];
const banner = () => document.querySelector('[data-testid="analytics-consent-banner"]') !== null;
const card = () =>
	document.querySelector('[data-testid="tour-card"]')?.hasAttribute('data-placement') ?? false;

function timedAnimate(this: Element, _frames: Keyframe[], options: KeyframeAnimationOptions) {
	const animation = {
		onfinish: null as (() => void) | null,
		cancel: () => clearTimeout(timer)
	};
	const timer = setTimeout(() => animation.onfinish?.(), Number(options.duration));
	return animation;
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	localStorage.clear();
	delete document.documentElement.dataset.tourAdmission;
	document.body.innerHTML = SHELL;
	vi.stubGlobal(
		'matchMedia',
		vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
	);
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			disconnect() {}
		}
	);
	Object.defineProperty(Element.prototype, 'checkVisibility', {
		configurable: true,
		value: () => true
	});
	Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: timedAnimate });
	vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(
		DOMRect.fromRect({ x: 8, y: 40, width: 200, height: 32 })
	);
});

afterEach(async () => {
	for (const component of mounted.splice(0).reverse()) await svelte.unmount(component);
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	document.body.replaceChildren();
});

async function page({ consentPending, order }: { consentPending: boolean; order?: string[] }) {
	vi.resetModules();
	vi.doMock('svelte', factories.svelte);
	vi.doMock('#lib/auth-client.js', factories.authClient);
	vi.doMock('@tolgee/svelte', factories.tolgee);
	vi.doUnmock('#lib/interruptions.svelte.ts');
	if (order) {
		vi.doMock('#lib/interruptions.svelte.ts', async () => {
			const actual = await vi.importActual<typeof Interruptions>('#lib/interruptions.svelte.ts');
			return { ...actual, claim: actual.interruptions(order) };
		});
	}
	svelte = await import('svelte');
	const { default: Bridge } = await import('./tour-bridge.svelte');
	const { default: Consent } = await import('../test-fixtures/ConsentEscapeHarness.svelte');
	const { AnalyticsPreferences } = await import('#lib/analytics/preferences.svelte.ts');
	const { AppTour } = await import('./tour-controller.svelte.ts');
	const { APP_SHELL_TOUR } = await import('./tours');
	const reply = Promise.withResolvers<TourStatus>();
	const tour = new AppTour(APP_SHELL_TOUR, {
		status: vi.fn(() => reply.promise),
		progress: vi.fn(async () => {}),
		finish: vi.fn(async () => {}),
		finishFailed: vi.fn()
	});
	const preferences = new AnalyticsPreferences({
		enabled: true,
		apiKey: 'phc_test',
		apiHost: 'https://analytics.example.com',
		uiHost: undefined
	});
	preferences.state = consentPending
		? { enabled: true, status: 'pending', bannerOpen: true }
		: { enabled: true, status: 'denied', bannerOpen: false };
	mounted.push(svelte.mount(Consent, { target: document.body, props: { preferences } }));
	mounted.push(
		svelte.mount(Bridge, {
			target: document.body,
			props: { tour, sidebarElement: null, viewerId: 'ada' }
		})
	);
	svelte.flushSync();
	return { reply, preferences };
}

async function advance(ms: number) {
	await vi.advanceTimersByTimeAsync(ms);
	svelte.flushSync();
}

describe('tour admission deadline', () => {
	it('starts a slow tour when nothing waits behind it', async () => {
		const { reply } = await page({ consentPending: false });
		await advance(5000);
		reply.resolve(null);
		await advance(0);
		expect(card()).toBe(true);
	});

	it('lets a waiting consent banner show after 4 s', async () => {
		const { reply } = await page({ consentPending: true });
		await advance(3999);
		expect(banner()).toBe(false);
		await advance(1);
		expect(banner()).toBe(true);
		reply.resolve(null);
		await advance(0);
		expect(card()).toBe(false);
	});

	it('starts the tour over a banner that a finished hint let through, without overlap', async () => {
		localStorage.setItem('tour:app-shell:finished-by', 'ada');
		const { reply } = await page({ consentPending: true });
		expect(banner()).toBe(true);
		await advance(5000);
		reply.resolve(null);
		await advance(0);
		expect(card()).toBe(true);
		expect(banner()).toBe(false);
	});
});

describe('an open tour under a higher interruption', () => {
	it('hides its card while the higher interruption shows', async () => {
		const { reply, preferences } = await page({
			consentPending: false,
			order: ['consent', 'tour', 'passkey']
		});
		reply.resolve(null);
		await advance(0);
		expect(card()).toBe(true);
		expect(document.documentElement.dataset.tourActive).toBe('');
		preferences.state = { enabled: true, status: 'pending', bannerOpen: true };
		await advance(0);
		expect({ banner: banner(), card: card() }).toEqual({ banner: true, card: false });
		expect(document.documentElement.dataset.tourActive).toBeUndefined();
		preferences.state = { enabled: true, status: 'denied', bannerOpen: false };
		await advance(300);
		expect({ banner: banner(), card: card() }).toEqual({ banner: false, card: true });
	});
});
