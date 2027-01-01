import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type * as Svelte from 'svelte';
import type * as SvelteReactivity from 'svelte/reactivity';
import { FormatIcu } from '@tolgee/format-icu';
import { TolgeeCore } from '@tolgee/svelte';
import en from '@repo/product-config/src/i18n/en.json';
import { goto } from '$app/navigation';
import { toast } from 'svelte-sonner';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));

const live = await vi.hoisted(async () => {
	const { SvelteMap } = await vi.importActual<typeof SvelteReactivity>(
		'../../../../node_modules/svelte/src/reactivity/index-client.js'
	);
	return new SvelteMap<string, unknown>();
});
const refetch = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('$app/state', () => ({
	page: {
		get url() {
			return live.get('url');
		}
	}
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}) }));
vi.mock('$app/paths', () => ({ resolve: (path: string) => path }));
vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), info: vi.fn() } }));
vi.mock('@stickerdaniel/convex-autumn-svelte/sveltekit', () => ({
	useCustomer: () => ({
		refetch,
		get customer() {
			return live.get('customer');
		}
	})
}));

import UpgradeReturn from './upgrade-return.svelte';

const free = {
	products: [{ id: 'free' }],
	features: { ai_chat_messages: { balance: 0, included_usage: 0 } }
};
const pro = {
	products: [{ id: 'pro' }],
	features: { ai_chat_messages: { balance: 30, included_usage: 30 } }
};

let component: ReturnType<typeof mount> | undefined;

function visit(path: string) {
	live.set('url', new URL(path, 'https://example.com'));
	flushSync();
}

async function returnTo(path: string, customer: unknown) {
	live.set('customer', customer);
	visit(path);
	const tolgee = TolgeeCore().use(FormatIcu()).init({ language: 'en', staticData: { en } });
	await tolgee.run();
	component = mount(UpgradeReturn, {
		target: document.body,
		context: new Map([['tolgeeContext', { tolgee }]])
	});
	flushSync();
	await settle(0);
}

async function settle(ms: number) {
	await vi.advanceTimersByTimeAsync(ms);
	flushSync();
}

async function leave() {
	if (component) await unmount(component);
	component = undefined;
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.clearAllMocks();
	refetch.mockImplementation(async () => {});
	vi.mocked(goto).mockImplementation(async (href) => {
		live.set('url', new URL(String(href), 'https://example.com'));
	});
});

afterEach(async () => {
	await leave();
	vi.useRealTimers();
});

describe('returning from a payment', () => {
	it('names the new plan and the AI messages once, then cleans the address', async () => {
		await returnTo('/en/app/ai-chat?thread=t1&upgraded=true#main-content', pro);

		expect(toast.success).toHaveBeenCalledExactlyOnceWith("You're on Pro now.", {
			description: '30 AI messages left this month.'
		});
		expect(goto).toHaveBeenCalledExactlyOnceWith('/en/app/ai-chat?thread=t1#main-content', {
			reset: false,
			replace: true
		});

		await settle(60_000);
		expect(toast.success).toHaveBeenCalledOnce();
		expect(toast.info).not.toHaveBeenCalled();
	});

	it('waits for a payment that arrives a few seconds later', async () => {
		refetch
			.mockImplementationOnce(async () => {})
			.mockImplementationOnce(async () => {
				live.set('customer', pro);
			});
		await returnTo('/en/app/community-chat?upgraded=true', free);
		expect(toast.success).not.toHaveBeenCalled();
		expect(goto).not.toHaveBeenCalled();

		await settle(60_000);

		expect(toast.success).toHaveBeenCalledOnce();
		expect(toast.info).not.toHaveBeenCalled();
		expect(refetch).toHaveBeenCalledTimes(2);
	});

	it.each([
		['the plan stays the same', free],
		['the customer cannot be read', null]
	])('claims no upgrade when %s', async (_case, customer) => {
		await returnTo('/en/app/community-chat?upgraded=true', customer);
		await settle(60_000);

		expect(toast.success).not.toHaveBeenCalled();
		expect(toast.info).toHaveBeenCalledExactlyOnceWith(
			en.billing.upgrade.pending,
			expect.anything()
		);
		expect(goto).toHaveBeenCalledExactlyOnceWith('/en/app/community-chat', expect.anything());
	});

	it('cleans the address again after another navigation took over', async () => {
		vi.mocked(goto).mockImplementationOnce(async () => {});
		await returnTo('/en/app/ai-chat?upgraded=true', pro);
		visit('/en/app/ai-chat?upgraded=true&thread=t1');

		expect(goto).toHaveBeenLastCalledWith('/en/app/ai-chat?thread=t1', expect.anything());
		expect(toast.success).toHaveBeenCalledOnce();
	});

	it('leaves the amount out when AI messages are unlimited', async () => {
		await returnTo('/en/app/community-chat?upgraded=true', {
			...pro,
			features: { ai_chat_messages: { balance: 0, included_usage: 'inf' } }
		});

		expect(toast.success).toHaveBeenCalledExactlyOnceWith("You're on Pro now.", {
			description: undefined
		});
	});

	it('stays silent after the member has left the app', async () => {
		await returnTo('/en/app/community-chat?upgraded=true', free);
		refetch.mockImplementationOnce(async () => {
			await leave();
			live.set('customer', pro);
		});
		await settle(60_000);

		expect(toast.success).not.toHaveBeenCalled();
		expect(toast.info).not.toHaveBeenCalled();
		expect(goto).not.toHaveBeenCalled();
	});

	it('says nothing on a normal visit', async () => {
		await returnTo('/en/app/community-chat', pro);
		await settle(60_000);

		expect(toast.success).not.toHaveBeenCalled();
		expect(refetch).not.toHaveBeenCalled();
		expect(goto).not.toHaveBeenCalled();
	});
});
