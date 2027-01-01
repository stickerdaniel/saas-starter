import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { inspect } from 'node:util';
import { getFunctionName } from 'convex/server';
import type { ConvexClient } from 'convex/browser';
import { mount, tick, unmount, type Component, type ComponentProps } from 'svelte';
import type * as Svelte from 'svelte';
import type * as SvelteReactivity from 'svelte/reactivity';
import { toast } from 'svelte-sonner';
import { goto, invalidate } from '$app/navigation';
import type { Plan } from 'atmn';
import { FormatIcu } from '@tolgee/format-icu';
import { TolgeeCore } from '@tolgee/svelte';
import en from '@repo/product-config/src/i18n/en.json';
import de from '@repo/product-config/src/i18n/de.json';
import es from '@repo/product-config/src/i18n/es.json';
import fr from '@repo/product-config/src/i18n/fr.json';
import { SUPPORTED_LANGUAGES, type LanguageCode } from '@repo/product-config/src/i18n/languages.ts';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));

const state = vi.hoisted(() => ({
	page: {
		url: new URL('https://example.com/en/pricing'),
		params: { lang: 'en' },
		data: {} as Record<string, unknown>
	}
}));

const autumn = vi.hoisted(() => ({
	customer: {
		products: [] as Array<{ id: string }>,
		features: { ai_chat_messages: { balance: 5, included_usage: 10 } }
	},
	checkout: vi.fn(),
	attach: vi.fn(),
	openBillingPortal: vi.fn(),
	refetch: vi.fn(),
	errors: new Map<unknown, Error>()
}));

const threadChat = vi.hoisted(() => vi.fn());

// Reactive like the real wrappers, whose customer and isAuthenticated are getters
// over Svelte state: a component that destructured them would not see a change.
const live = await vi.hoisted(async () => {
	const { SvelteMap } = await vi.importActual<typeof SvelteReactivity>(
		'../../../../node_modules/svelte/src/reactivity/index-client.js'
	);
	return new SvelteMap<'customer' | 'authenticated', unknown>();
});

vi.mock('$app/state', () => ({ page: state.page }));
vi.mock('$app/navigation', () => ({
	goto: vi.fn(),
	invalidate: vi.fn(async () => {}),
	afterNavigate: vi.fn()
}));
vi.mock('$app/paths', () => ({ resolve: (path: string) => path }));
vi.mock('@stickerdaniel/convex-autumn-svelte/sveltekit', () => ({
	useCustomer: () => ({
		...autumn,
		get customer() {
			return live.get('customer') ?? autumn.customer;
		}
	}),
	// Mirrors the wrapper: a failed action resolves to null and exposes its error.
	useAutumnOperation: (action: (...args: unknown[]) => unknown) => ({
		execute: action,
		isLoading: false,
		get error() {
			return autumn.errors.get(action) ?? null;
		}
	})
}));
vi.mock('#lib/auth/account-auth.svelte.ts', () => ({
	useAuth: () => ({
		get isAuthenticated() {
			return live.get('authenticated') ?? true;
		},
		isLoading: false
	})
}));
vi.mock('#lib/auth-client.js', () => ({
	authClient: {
		useSession: () => ({
			subscribe: (callback: (value: unknown) => void) => {
				callback({ data: { user: { id: 'user-1' }, session: {} }, isPending: false });
				return () => {};
			}
		})
	}
}));
vi.mock('runed/kit', () => ({ useSearchParams: () => ({ checkout: '' }) }));
vi.mock('svelte-sonner', () => ({ toast: { error: vi.fn() } }));
vi.mock('@repo/ui/src/hooks/use-haptic.svelte.ts', () => ({ haptic: { trigger: vi.fn() } }));
vi.mock('#lib/components/SEOHead.svelte', () => ({ default: () => {} }));
vi.mock('../../../routes/[[lang]]/app/ai-chat/thread-chat.svelte', () => ({
	default: threadChat
}));
vi.mock('#lib/server/auth-layout-data.js', () => ({ billingPageAuthLoad: async () => ({}) }));
const catalog = vi.hoisted(() => {
	const yearly: Partial<Plan> = { price: { amount: 12, interval: 'year' } };
	return { yearly, pro: yearly };
});
vi.mock('@repo/backend/autumn.config.ts', async () => {
	const { atmn, feature, plan } = await import('atmn');
	const messages = feature({
		featureId: 'messages',
		name: 'Messages',
		type: 'metered',
		consumable: true
	});
	const monthly = { interval: 'month' } as const;
	const plans = () => [
		plan({
			planId: 'free',
			name: 'Free',
			versionSlug: 'v1',
			active: false,
			items: [{ featureId: messages.featureId, included: 3, reset: monthly }]
		}),
		plan({
			planId: 'free',
			name: 'Free',
			versionSlug: 'v2',
			active: true,
			items: [{ featureId: messages.featureId, included: 5, reset: monthly }]
		}),
		plan({
			planId: 'pro',
			name: 'Pro',
			versionSlug: 'v1',
			active: true,
			items: [{ featureId: messages.featureId, unlimited: true, reset: monthly }],
			...catalog.pro
		})
	];
	return {
		get default() {
			return atmn({ features: [messages], plans: plans() });
		}
	};
});

import ChatTestProvider from '#lib/chat/ui/test-fixtures/ChatTestProvider.svelte';
import CheckoutProviderHarness from './test-fixtures/CheckoutProviderHarness.svelte';
import CheckoutManagerProbe from './test-fixtures/CheckoutManagerProbe.svelte';
import type { BillingCheckoutManager } from './checkout-context.svelte.ts';
import NavUserHarness from './test-fixtures/NavUserHarness.svelte';
import PricingThree from '#blocks/pricing/pricing-three.svelte';
import PricingPage from '../../../routes/[[lang]]/(marketing)/pricing/+page.svelte';
import { load as loadPricingPage } from '../../../routes/[[lang]]/(marketing)/pricing/+page.server';
import AIChatPage from '../../../routes/[[lang]]/app/ai-chat/+page.svelte';
import { publicPricing } from '#lib/server/pricing.js';
import {
	createMarketingMarkdownResponse,
	getMarketingMarkdownDocument
} from '#lib/markdown/marketing.js';

// Carried by every rejected operation below; no console argument may reveal it.
const secret = 'provider-secret-5a';
const usable = { usable: true } as const;
const unavailable = { usable: false, reason: 'unavailable' } as const;
const pricing = publicPricing('en');
const catalogs = { en, de, es, fr } satisfies Record<LanguageCode, unknown>;

let component: ReturnType<typeof mount> | undefined;
let client: ConvexClient;
let consoleOutput: () => string;

async function mountUnderProvider<Props extends Record<string, unknown>>(
	content: Component<Props>,
	contentProps: Props,
	language: LanguageCode = 'en'
): Promise<void> {
	const tolgee = TolgeeCore()
		.use(FormatIcu())
		.init({ language, staticData: { [language]: catalogs[language] } });
	await tolgee.run();
	component = mount(ChatTestProvider, {
		target: document.body,
		props: {
			client,
			content: CheckoutProviderHarness as unknown as Component<Record<string, unknown>>,
			contentProps: { content, contentProps },
			provideTolgee: false
		},
		context: new Map([['tolgeeContext', { tolgee }]])
	});
	await tick();
}

function statusText(): string {
	return [...document.querySelectorAll('[role="status"]')].map((node) => node.textContent).join();
}

beforeEach(() => {
	live.clear();
	state.page.url = new URL('https://example.com/en/pricing');
	state.page.data = {};
	autumn.errors.clear();
	autumn.checkout.mockReset();
	autumn.attach.mockReset();
	autumn.openBillingPortal.mockReset().mockResolvedValue(null);
	threadChat.mockReset();
	// The sidebar reads the viewport and observes its own size.
	vi.stubGlobal('matchMedia', (query: string) => ({
		matches: false,
		media: query,
		addEventListener() {},
		removeEventListener() {}
	}));
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		}
	);
	vi.mocked(toast.error).mockClear();
	vi.mocked(goto).mockClear();
	vi.mocked(invalidate).mockClear();
	client = {
		disabled: false,
		closed: false,
		client: { localQueryResult: () => undefined },
		onUpdate: () => () => {},
		mutation: vi.fn(() => new Promise(() => {})),
		query: vi.fn()
	} as unknown as ConvexClient;
	const spies = (['error', 'warn', 'info', 'log', 'debug'] as const).map((method) =>
		vi.spyOn(console, method).mockImplementation(() => {})
	);
	consoleOutput = () =>
		inspect(
			spies.map((spy) => spy.mock.calls),
			{ depth: null }
		);
});

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.replaceChildren();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('billing checkout provider', () => {
	const confirmationPreview = {
		url: null,
		customer_id: 'customer_1',
		has_prorations: false,
		lines: [{ description: 'Pro - $10 / month', amount: 10, item: {} }],
		total: 10,
		currency: 'usd',
		options: [],
		product: { id: 'pro', name: 'Pro', items: [] }
	};

	function checkoutButton(): HTMLButtonElement {
		return document.querySelector<HTMLButtonElement>('[data-testid="pricing-checkout-pro"]')!;
	}

	function confirmationDialog(): Element | null {
		return document.querySelector('[role="alertdialog"]');
	}

	/** Holds the confirmation dialog's chunk until the test releases it. */
	function holdDialogChunk() {
		let release!: () => void;
		const gate = new Promise<void>((resolve) => (release = resolve));
		const chunk = { requested: false, release };
		vi.doUnmock('./checkout-dialog.svelte');
		vi.doMock('./checkout-dialog.svelte', async (importOriginal) => {
			chunk.requested = true;
			await gate;
			return importOriginal();
		});
		return chunk;
	}

	// The provider loads the dialog on first open. Transforming it takes longer
	// than a waitFor under a full run; holding the chunk still goes through the mock.
	beforeAll(() => import('./checkout-dialog.svelte'));

	afterEach(() => {
		vi.doUnmock('./checkout-dialog.svelte');
	});

	it.each([
		['unresolved', {}],
		['unavailable', { capabilities: { billing: unavailable, ai: usable } }],
		[
			'unavailable without the local override',
			{ capabilities: { billing: unavailable, ai: usable }, localE2E: { billing: false } }
		]
	])('offers no checkout while billing is %s', async (_state, data) => {
		state.page.data = data;
		await mountUnderProvider(PricingThree, { pricing });

		expect(checkoutButton().disabled).toBe(true);
		expect(statusText()).toContain(en.capabilities.billing_unavailable);
		checkoutButton().click();
		await tick();
		expect(autumn.checkout).not.toHaveBeenCalled();
	});

	it.each([
		['usable', { capabilities: { billing: usable, ai: unavailable } }],
		['enabled by the local e2e override', { localE2E: { billing: true } }]
	])('starts checkout when billing is %s', async (_state, data) => {
		state.page.data = data;
		autumn.checkout.mockReturnValue(new Promise(() => {}));
		await mountUnderProvider(PricingThree, { pricing });

		expect(statusText()).not.toContain(en.capabilities.billing_unavailable);
		checkoutButton().click();
		await tick();
		expect(autumn.checkout).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ productId: 'pro' })
		);
	});

	it('reports a failed checkout with a fixed diagnostic', async () => {
		state.page.data = { capabilities: { billing: usable, ai: unavailable } };
		autumn.checkout.mockResolvedValue(null);
		autumn.errors.set(autumn.checkout, new Error(secret));
		await mountUnderProvider(PricingThree, { pricing });

		checkoutButton().click();

		await vi.waitFor(() =>
			expect(toast.error).toHaveBeenCalledExactlyOnceWith(en.billing.checkout_failed)
		);
		expect(console.error).toHaveBeenCalledExactlyOnceWith('[BillingCheckout.start] Failed');
		expect(consoleOutput()).not.toContain(secret);
	});

	it('keeps a failed confirmation retryable with a fixed diagnostic', async () => {
		state.page.data = { capabilities: { billing: usable, ai: unavailable } };
		autumn.checkout.mockResolvedValue(confirmationPreview);
		autumn.attach.mockResolvedValue(null);
		autumn.errors.set(autumn.attach, new Error(secret));
		await mountUnderProvider(PricingThree, { pricing });
		checkoutButton().click();
		const confirm = await vi.waitFor(() => {
			const button = document.querySelector<HTMLButtonElement>(
				'[data-testid="billing-checkout-confirm"]'
			);
			expect(button).not.toBeNull();
			return button!;
		});

		confirm.click();

		await vi.waitFor(() =>
			expect(toast.error).toHaveBeenCalledExactlyOnceWith(en.billing.attach_failed)
		);
		expect(autumn.attach).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ productId: 'pro' })
		);
		expect(console.error).toHaveBeenCalledExactlyOnceWith('[BillingCheckout.confirm] Failed');
		expect(consoleOutput()).not.toContain(secret);
		await tick();
		expect(document.body.textContent).toContain(en.billing.confirmation.title);
		expect(confirm.disabled).toBe(false);
		confirm.click();
		await vi.waitFor(() => expect(autumn.attach).toHaveBeenCalledTimes(2));
	});

	it('shows the confirmation once a dialog requested by an open checkout loads', async () => {
		state.page.data = { capabilities: { billing: usable, ai: unavailable } };
		autumn.checkout.mockResolvedValue(confirmationPreview);
		const chunk = holdDialogChunk();
		await mountUnderProvider(PricingThree, { pricing });

		checkoutButton().click();
		await vi.waitFor(() => expect(chunk.requested).toBe(true));
		expect(confirmationDialog()).toBeNull();

		chunk.release();
		await vi.waitFor(() =>
			expect(confirmationDialog()?.textContent).toContain(en.billing.confirmation.title)
		);
	});

	it('ignores a second checkout while the dialog loads', async () => {
		state.page.data = { capabilities: { billing: usable, ai: unavailable } };
		autumn.checkout
			.mockResolvedValueOnce(confirmationPreview)
			.mockResolvedValue({ ...confirmationPreview, total: 20 });
		const chunk = holdDialogChunk();
		await mountUnderProvider(PricingThree, { pricing });
		checkoutButton().click();
		await new Promise((resolve) => setTimeout(resolve));
		expect(checkoutButton().disabled).toBe(false);

		checkoutButton().click();
		await tick();
		chunk.release();

		await vi.waitFor(() =>
			expect(document.querySelector('[data-testid="billing-checkout-total"]')?.textContent).toBe(
				'$10.00'
			)
		);
		expect(autumn.checkout).toHaveBeenCalledOnce();
	});

	it('closes a checkout whose dialog fails to load and loads it on the next one', async () => {
		state.page.data = { capabilities: { billing: usable, ai: unavailable } };
		autumn.checkout.mockResolvedValue(confirmationPreview);
		vi.doUnmock('./checkout-dialog.svelte');
		vi.doMock('./checkout-dialog.svelte', () => {
			throw new Error('Failed to fetch dynamically imported module');
		});
		await mountUnderProvider(PricingThree, { pricing });

		checkoutButton().click();
		await vi.waitFor(() =>
			expect(toast.error).toHaveBeenCalledExactlyOnceWith(en.billing.checkout_failed)
		);
		expect(confirmationDialog()).toBeNull();

		vi.doUnmock('./checkout-dialog.svelte');
		checkoutButton().click();
		await vi.waitFor(() =>
			expect(confirmationDialog()?.textContent).toContain(en.billing.confirmation.title)
		);
		expect(autumn.checkout).toHaveBeenCalledTimes(2);
	});

	it('shows nothing when the checkout closes before its dialog loads', async () => {
		state.page.data = { capabilities: { billing: usable, ai: unavailable } };
		autumn.checkout.mockResolvedValue(confirmationPreview);
		const chunk = holdDialogChunk();
		let checkout!: BillingCheckoutManager;
		await mountUnderProvider(CheckoutManagerProbe, { expose: (manager) => (checkout = manager) });
		await checkout.start({ productId: 'pro' });
		await vi.waitFor(() => expect(chunk.requested).toBe(true));

		checkout.cancel();
		chunk.release();
		await vi.dynamicImportSettled();
		await tick();
		expect(confirmationDialog()).toBeNull();

		await checkout.start({ productId: 'pro' });
		await vi.waitFor(() =>
			expect(confirmationDialog()?.textContent).toContain(en.billing.confirmation.title)
		);
	});

	it('checks out with a session the client recovered after mount', async () => {
		state.page.data = { capabilities: { billing: usable, ai: unavailable } };
		autumn.checkout.mockReturnValue(new Promise(() => {}));
		live.set('authenticated', false);
		await mountUnderProvider(PricingThree, { pricing });

		live.set('authenticated', true);
		await tick();
		checkoutButton().click();
		await tick();
		expect(goto).not.toHaveBeenCalled();
		expect(autumn.checkout).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ productId: 'pro' })
		);
	});

	it('offers billing management once the customer becomes Pro after mount', async () => {
		state.page.data = { capabilities: { billing: usable, ai: unavailable } };
		await mountUnderProvider(PricingThree, { pricing });
		expect(checkoutButton()).not.toBeNull();

		live.set('customer', { ...autumn.customer, products: [{ id: 'pro' }] });
		await tick();
		expect(document.querySelector('[data-testid="pricing-manage-pro"]')).not.toBeNull();
		expect(checkoutButton()).toBeNull();
	});
});

describe('user menu billing portal', () => {
	async function billingMenuItem(): Promise<HTMLElement> {
		await mountUnderProvider(NavUserHarness, {});
		document
			.getElementById('user-menu-trigger')!
			.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		return vi.waitFor(() => {
			const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
				(node) => node.textContent?.trim() === en.app.user_menu.billing
			);
			expect(item).toBeDefined();
			return item!;
		});
	}

	it.each([
		['unresolved', {}],
		['unavailable', { capabilities: { billing: unavailable, ai: usable } }]
	])('offers no billing portal while billing is %s', async (_state, data) => {
		state.page.data = data;
		const billing = await billingMenuItem();

		expect(billing.getAttribute('aria-disabled')).toBe('true');
		expect(billing.title).toBe(en.capabilities.billing_unavailable);
		billing.click();
		await tick();
		expect(autumn.openBillingPortal).not.toHaveBeenCalled();
	});

	it('opens the billing portal when billing is usable', async () => {
		state.page.data = { capabilities: { billing: usable, ai: usable } };
		const billing = await billingMenuItem();

		expect(billing.getAttribute('aria-disabled')).not.toBe('true');
		billing.click();
		await tick();
		expect(autumn.openBillingPortal).toHaveBeenCalledExactlyOnceWith({
			returnUrl: window.location.href
		});
	});
});

describe('AI chat page capability gate', () => {
	const viewer = { _id: 'user-1', name: 'Visitor' };

	async function mountPage(data: Record<string, unknown>, thread?: string): Promise<void> {
		state.page.url = new URL(
			`https://example.com/en/app/ai-chat${thread ? `?thread=${thread}` : ''}`
		);
		// The root provider and the page read the same load data.
		state.page.data = { viewer, capabilitiesResolved: 'capabilities' in data, ...data };
		await mountUnderProvider(AIChatPage as unknown as Component<{ data: unknown }>, {
			data: state.page.data
		});
	}

	function warmThreadRequests(): unknown[] {
		return vi
			.mocked(client.mutation)
			.mock.calls.filter(
				([reference]) => getFunctionName(reference) === 'aiChat/threads:getOrCreateWarmThread'
			);
	}

	describe.each([
		[
			'AI unavailable',
			{ capabilities: { billing: usable, ai: unavailable } },
			en.capabilities.ai_unavailable
		],
		[
			'billing unavailable',
			{ capabilities: { billing: unavailable, ai: usable } },
			en.capabilities.billing_unavailable
		]
	])('with %s', (_state, data, message) => {
		it('shows the unavailable state and resolves no thread', async () => {
			await mountPage(data);

			expect(statusText()).toContain(message);
			expect(warmThreadRequests()).toHaveLength(0);
			expect(threadChat).not.toHaveBeenCalled();
		});

		it('does not open a linked thread', async () => {
			await mountPage(data, 'thread-1');

			expect(statusText()).toContain(message);
			expect(threadChat).not.toHaveBeenCalled();
		});
	});

	describe('after a failed lookup on the server', () => {
		const failed = {
			capabilities: { billing: unavailable, ai: unavailable },
			capabilitiesResolved: false
		};

		async function mountWithoutAnswer(): Promise<(value: unknown) => Promise<void>> {
			let answer: unknown;
			let publish: ((value: unknown) => void) | undefined;
			client = {
				...client,
				client: {
					localQueryResult: (name: string) =>
						name === 'capabilities:getUsability' ? answer : undefined
				},
				onUpdate: (reference: never, _args: unknown, onValue: (value: unknown) => void) => {
					if (getFunctionName(reference) === 'capabilities:getUsability') publish = onValue;
					return () => {};
				}
			} as unknown as ConvexClient;
			await mountPage(failed);
			await vi.waitFor(() => expect(publish).toBeTypeOf('function'));
			return async (value) => {
				answer = value;
				publish!(value);
				await tick();
			};
		}

		it('waits instead of calling the chat unavailable', async () => {
			await mountWithoutAnswer();

			expect(statusText()).toContain(en.aria.loading);
			expect(statusText()).not.toContain(en.capabilities.ai_unavailable);
			expect(warmThreadRequests()).toHaveLength(0);
			expect(invalidate).not.toHaveBeenCalled();
		});

		it('opens the chat and loads the billing state once the backend answers', async () => {
			const answer = await mountWithoutAnswer();
			await answer({ billing: usable, ai: usable });

			expect(warmThreadRequests()).toHaveLength(1);
			expect(invalidate).toHaveBeenCalledExactlyOnceWith('app:auth');
		});

		it('says so once the backend answers that AI is unavailable', async () => {
			const answer = await mountWithoutAnswer();
			await answer({ billing: usable, ai: unavailable });

			expect(statusText()).toContain(en.capabilities.ai_unavailable);
			expect(warmThreadRequests()).toHaveLength(0);
		});
	});

	it('resolves a warm thread when AI and billing are usable', async () => {
		await mountPage({ capabilities: { billing: usable, ai: usable } });

		expect(warmThreadRequests()).toHaveLength(1);
		expect(statusText()).toContain(en.aria.loading);
		expect(threadChat).not.toHaveBeenCalled();
	});

	it('opens a linked thread when AI and billing are usable', async () => {
		await mountPage({ capabilities: { billing: usable, ai: usable } }, 'thread-1');

		expect(threadChat).toHaveBeenCalledOnce();
		expect(threadChat.mock.calls[0]![1].threadId).toBe('thread-1');
		expect(warmThreadRequests()).toHaveLength(0);
	});

	it('lets the local e2e override enable chat without capabilities', async () => {
		await mountPage({
			capabilities: { billing: unavailable, ai: unavailable },
			localE2E: { aiChat: true }
		});

		expect(warmThreadRequests()).toHaveLength(1);
		expect(statusText()).not.toContain(en.capabilities.ai_unavailable);
	});

	it('starts an upgrade from the chat when billing is usable', async () => {
		autumn.checkout.mockReturnValue(new Promise(() => {}));
		await mountPage({ capabilities: { billing: usable, ai: usable } }, 'thread-1');

		void threadChat.mock.calls[0]![1].onUpgrade();
		await tick();

		expect(autumn.checkout).toHaveBeenCalledOnce();
		const successUrl = new URL(autumn.checkout.mock.calls[0]![0].successUrl);
		expect(successUrl.searchParams.get('thread')).toBeNull();
		expect(successUrl.searchParams.get('upgraded')).toBe('true');
	});

	it('refuses an upgrade from locally enabled chat while billing is unresolved', async () => {
		await mountPage({ localE2E: { aiChat: true } }, 'thread-1');

		await threadChat.mock.calls[0]![1].onUpgrade();

		expect(toast.error).toHaveBeenCalledExactlyOnceWith(en.capabilities.billing_unavailable);
		expect(autumn.checkout).not.toHaveBeenCalled();
	});

	it('backs off a failed warm thread with a fixed diagnostic', async () => {
		vi.mocked(client.mutation).mockRejectedValue(new Error(secret));
		await mountPage({ capabilities: { billing: usable, ai: usable } });

		await vi.waitFor(() =>
			expect(console.error).toHaveBeenCalledExactlyOnceWith('[AIChat.resolveWarmThread] Failed')
		);
		await tick();
		expect(warmThreadRequests()).toHaveLength(1);
		expect(goto).not.toHaveBeenCalled();
		expect(statusText()).toContain(en.aria.loading);
		expect(consoleOutput()).not.toContain(secret);
	});
});

describe('public pricing', () => {
	const cards = {
		en: {
			free: ['$0', '5 community messages per month'],
			pro: ['$12 / year', 'Unlimited community messages']
		},
		de: {
			free: ['0 $', '5 Community-Nachrichten pro Monat'],
			pro: ['12 $ / Jahr', 'Unbegrenzte Community-Nachrichten']
		},
		es: {
			free: ['0 US$', '5 mensajes en la comunidad por mes'],
			pro: ['12 US$ / año', 'Mensajes en la comunidad ilimitados']
		},
		fr: {
			free: ['0 $US', '5 messages communautaires par mois'],
			pro: ['12 $US / an', 'Messages communautaires illimités']
		}
	} satisfies Record<LanguageCode, { free: string[]; pro: string[] }>;

	const readable = (text: string | null) => (text ?? '').replace(/\s+/g, ' ');

	const languages = SUPPORTED_LANGUAGES.map(({ code }) => code);

	beforeEach(() => {
		catalog.pro = catalog.yearly;
	});

	async function renderCards(lang: LanguageCode) {
		const data = await loadPricingPage({ params: { lang } } as unknown as Parameters<
			typeof loadPricingPage
		>[0]);
		await mountUnderProvider(
			PricingPage,
			{ data } as unknown as ComponentProps<typeof PricingPage>,
			lang
		);
		const [free = '', pro = ''] = [...document.querySelectorAll('[data-slot="card"]')].map((card) =>
			readable(card.textContent)
		);
		return { free, pro };
	}

	async function pricingMarkdown(lang: LanguageCode) {
		const response = createMarketingMarkdownResponse(getMarketingMarkdownDocument('pricing'), {
			origin: 'https://example.com',
			pathname: `/${lang}/pricing`,
			lang
		});
		return (await response.text()).replace(/\\([!-/:-@[-`{-~])/g, '$1');
	}

	it.each(languages)('shows the active catalog plans on the %s page', async (lang) => {
		const { free, pro } = await renderCards(lang);

		for (const text of cards[lang].free) expect(free).toContain(text);
		for (const text of cards[lang].pro) expect(pro).toContain(text);
	});

	it.each(languages)('describes the same plans in the %s Markdown', async (lang) => {
		const text = await pricingMarkdown(lang);

		expect(text).toContain('## Free tier\n\n- Price: $0\n- 5 community messages per month\n');
		expect(text).toContain(
			'## Pro tier\n\n- Price: $12 per year\n- Unlimited community messages\n'
		);
	});

	const limited = {
		en: ['2 community messages per month', 'unlimited'],
		de: ['2 Community-Nachrichten pro Monat', 'unbegrenzt'],
		es: ['2 mensajes en la comunidad por mes', 'ilimitado'],
		fr: ['2 messages communautaires par mois', 'illimité']
	} satisfies Record<LanguageCode, [string, string]>;

	it.each(languages)(
		'makes no unlimited claim for a limited Pro plan on the %s page',
		async (lang) => {
			catalog.pro = {
				...catalog.yearly,
				items: [{ featureId: 'messages', included: 2, reset: { interval: 'month' } }]
			};
			const [allowance, unlimited] = limited[lang];
			const { pro } = await renderCards(lang);

			expect(pro).toContain(allowance);
			expect(pro.toLowerCase()).not.toContain(unlimited);
		}
	);

	const oneOff = {
		en: '$12 one-time',
		de: '12 $ einmalig',
		es: '12 US$ (pago único)',
		fr: '12 $US (paiement unique)'
	} satisfies Record<LanguageCode, string>;

	it.each(languages)('labels a one-time Pro price on the %s page', async (lang) => {
		catalog.pro = { price: { amount: 12, interval: 'one_off' } };
		const { pro } = await renderCards(lang);

		expect(pro).toContain(oneOff[lang]);
		expect(await pricingMarkdown(lang)).toContain('## Pro tier\n\n- Price: $12 one-time\n');
	});

	it.each(languages)(
		'shows no base price for a usage-priced Pro plan on the %s page',
		async (lang) => {
			catalog.pro = {
				price: null,
				items: [
					{
						featureId: 'messages',
						reset: { interval: 'month' },
						price: { amount: 2, interval: 'month', billingMethod: 'usage_based' }
					}
				]
			};
			const { free, pro } = await renderCards(lang);

			expect(free).toContain(cards[lang].free[0]);
			expect(pro).not.toContain('$');
			expect(await pricingMarkdown(lang)).toContain(
				'## Pro tier\n\n- 0 community messages per month\n'
			);
		}
	);

	it.each(languages)(
		'shows no price for a Pro plan whose base price is omitted on the %s page',
		async (lang) => {
			catalog.pro = {};
			const { pro } = await renderCards(lang);

			expect(pro).not.toContain('$');
			expect(await pricingMarkdown(lang)).toContain(
				'## Pro tier\n\n- Unlimited community messages\n'
			);
		}
	);

	it.each(languages)(
		'shows a zero price for a Pro plan whose base price is removed on the %s page',
		async (lang) => {
			catalog.pro = { price: null };
			const { pro } = await renderCards(lang);

			expect(pro).toContain(cards[lang].free[0]);
			expect(await pricingMarkdown(lang)).toContain('## Pro tier\n\n- Price: $0\n');
		}
	);

	it('loads the Markdown registry while the catalog has no purchasable Pro plan', async () => {
		catalog.pro = { archived: true };
		vi.resetModules();
		const markdown = await import('#lib/markdown/marketing.js');
		const context = { origin: 'https://example.com', pathname: '/en', lang: 'en' };

		expect(
			markdown.renderMarketingMarkdown(markdown.getMarketingMarkdownDocument('home'), context)
		).toContain('content_type');
		expect(() =>
			markdown.renderMarketingMarkdown(markdown.getMarketingMarkdownDocument('pricing'), context)
		).toThrow('no active pro plan');
	});
});
