import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount, type Component } from 'svelte';
import type * as Svelte from 'svelte';
import { ConvexClient } from 'convex/browser';
import { getFunctionName, type FunctionReference } from 'convex/server';
import { api } from '@repo/backend/convex/_generated/api.js';
import { clearPersistedChatState } from '../core/chat-persisted-state.ts';
import ChatTestProvider from './test-fixtures/ChatTestProvider.svelte';
import AIChatPage from '../../../routes/[[lang]]/app/ai-chat/+page.svelte';
import CommunityChatPage from '../../../routes/[[lang]]/app/community-chat/+page.svelte';
import en from '@repo/product-config/src/i18n/en.json';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('svelte/reactivity', () => import('./test-fixtures/client-reactivity.ts'));
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));

const page = vi.hoisted(() => ({
	url: new URL('https://example.com/en'),
	params: { lang: 'en' },
	data: { lang: 'en' } as Record<string, unknown>
}));
const billing = vi.hoisted(() => ({
	customer: null as unknown,
	refetch: (): Promise<void> => Promise.resolve()
}));

vi.mock('$app/state', () => ({ page }));
vi.mock('$app/env', () => ({ browser: true, dev: true, building: false, version: 'test-build' }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), afterNavigate: vi.fn() }));
vi.mock('$app/paths', () => ({ resolve: (path: string) => path }));
vi.mock('@stickerdaniel/convex-autumn-svelte/sveltekit', () => ({
	useCustomer: () => ({
		get customer() {
			return billing.customer;
		},
		refetch: () => billing.refetch()
	})
}));
vi.mock('#lib/components/billing/index.js', () => ({
	useBillingCheckout: () => ({ start: vi.fn(), isLoading: false })
}));
vi.mock('#lib/auth-client.js', () => ({
	authClient: {
		useSession: () => ({
			subscribe: (callback: (value: { data: null; isPending: false }) => void) => {
				callback({ data: null, isPending: false });
				return () => {};
			}
		})
	}
}));
vi.mock('@mmailaender/convex-better-auth-svelte/svelte', () => ({
	useAuth: () => ({ isAuthenticated: true, isLoading: false })
}));
vi.mock('#lib/hooks/use-haptic.svelte.ts', () => ({ haptic: { trigger: vi.fn() } }));
vi.mock('svelte-sonner', () => ({ toast: { error: vi.fn() } }));
vi.mock('#lib/components/SEOHead.svelte', () => ({ default: () => {} }));
vi.mock('#lib/chat/ui/ChatMessages.svelte', () => ({ default: () => {} }));
vi.mock('#lib/chat/ui/ChatAttachments.svelte', () => ({ default: () => {} }));

let component: ReturnType<typeof mount> | undefined;
let client: ConvexClient;
const originalElementAnimate = Element.prototype.animate;

const textarea = () => document.querySelector<HTMLTextAreaElement>('textarea')!;

async function sendFrom(button: () => HTMLButtonElement | null, text: string) {
	textarea().value = text;
	textarea().dispatchEvent(new Event('input', { bubbles: true }));
	await tick();
	button()?.click();
	await new Promise<void>((resolve) => setTimeout(resolve, 0));
	await tick();
}

function sent(reference: FunctionReference<'mutation'>) {
	return vi
		.mocked(client.mutation)
		.mock.calls.filter(([called]) => getFunctionName(called) === getFunctionName(reference))
		.map(([, args]) => args);
}

async function enter(Page: Component<{ data: Record<string, unknown> }>, path: string) {
	page.url = new URL(`https://example.com${path}`);
	page.data = {
		lang: 'en',
		viewer: { _id: 'user-1', name: 'Visitor' },
		messages: [],
		capabilitiesResolved: true,
		capabilities: { billing: { usable: true }, ai: { usable: true } }
	};
	const contentProps = { data: page.data };
	component = mount(ChatTestProvider<typeof contentProps>, {
		target: document.body,
		props: { client, content: Page as unknown as Component<typeof contentProps>, contentProps }
	});
	await vi.waitFor(() => expect(textarea()).not.toBeNull());
}

const surfaces = [
	{
		name: 'AI chat',
		Page: AIChatPage,
		path: '/en/app/ai-chat?thread=thread-a',
		send: api.aiChat.messages.sendMessage,
		expected: expect.objectContaining({ threadId: 'thread-a', prompt: 'hello' }),
		depleted: { products: [], features: { ai_chat_messages: { balance: 0, included_usage: 10 } } },
		button: () =>
			document.querySelector<HTMLButtonElement>(`button[aria-label="${en.chat.aria.send}"]`)
	},
	{
		name: 'community chat',
		Page: CommunityChatPage,
		path: '/en/app/community-chat',
		send: api.messages.send,
		expected: { body: 'hello' },
		depleted: { products: [], features: { messages: { balance: 0, included_usage: 10 } } },
		button: () =>
			document.querySelector<HTMLButtonElement>(
				`button[aria-label="${en.chat.input.send_tooltip}"]`
			)
	}
];

beforeEach(() => {
	localStorage.clear();
	billing.refetch = () => Promise.resolve();
	Object.defineProperty(Element.prototype, 'animate', {
		configurable: true,
		value: vi.fn(() => ({ cancel: vi.fn(), finished: Promise.resolve() }))
	});
	Object.defineProperty(Element.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		}
	);
	client = new ConvexClient('https://unknown-customer-test.convex.cloud', { disabled: true });
	vi.spyOn(client, 'query').mockResolvedValue({});
	vi.spyOn(client, 'mutation').mockImplementation(() => new Promise(() => {}));
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.replaceChildren();
	clearPersistedChatState();
	await client.close();
	localStorage.clear();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	Reflect.deleteProperty(Element.prototype, 'scrollTo');
	Object.defineProperty(Element.prototype, 'animate', {
		configurable: true,
		value: originalElementAnimate
	});
});

describe.each(surfaces)('$name composer', ({ Page, path, send, expected, depleted, button }) => {
	it('sends while the billing customer is unknown', async () => {
		billing.customer = null;
		await enter(Page as Component<{ data: Record<string, unknown> }>, path);

		await sendFrom(button, 'hello');

		expect(sent(send)).toEqual([expected]);
	});

	it('stays locked for a known customer with no messages left', async () => {
		billing.customer = depleted;
		await enter(Page as Component<{ data: Record<string, unknown> }>, path);

		await sendFrom(button, 'hello');

		expect(sent(send)).toEqual([]);
	});
});

describe('community chat composer', () => {
	it('sends again while the billing refresh after a send is pending', async () => {
		const community = surfaces[1]!;
		billing.customer = null;
		billing.refetch = () => new Promise(() => {});
		vi.mocked(client.mutation).mockResolvedValue(null);
		await enter(community.Page as Component<{ data: Record<string, unknown> }>, community.path);

		await sendFrom(community.button, 'hello');
		await sendFrom(community.button, 'again');

		expect(sent(community.send)).toEqual([{ body: 'hello' }, { body: 'again' }]);
	});
});
