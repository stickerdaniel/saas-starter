import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type * as Svelte from 'svelte';
import type * as ConvexSvelte from 'convex-svelte';
import type { ConvexClient } from 'convex/browser';
import en from '@repo/product-config/src/i18n/en.json';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));
vi.mock('$app/env', () => ({ browser: true }));
vi.mock('$app/state', () => ({ page: { data: { lang: 'en' } } }));
vi.mock('convex-svelte', async (importOriginal) => ({
	...(await importOriginal<typeof ConvexSvelte>()),
	usePaginatedQuery: () => ({
		results: [],
		status: 'LoadingFirstPage',
		isLoading: true,
		error: undefined,
		loadMore() {}
	}),
	useQuery: () => ({ data: [], isLoading: false })
}));

import ChatTestProvider from '#lib/chat/ui/test-fixtures/ChatTestProvider.svelte';
import ThreadsOverview from './threads-overview.svelte';
import { SupportContext } from './support-context.svelte.ts';

let component: ReturnType<typeof mount> | undefined;

function mountOverview(resolveOwner: (support: SupportContext) => void) {
	const support = new SupportContext(() => false);
	resolveOwner(support);
	component = mount(ChatTestProvider<Record<string, never>>, {
		target: document.body,
		props: {
			client: {} as ConvexClient,
			content: ThreadsOverview,
			supportThread: support,
			contentProps: {}
		}
	});
	flushSync();
}

beforeEach(() => {
	vi.stubGlobal('matchMedia', () => ({
		matches: false,
		addEventListener() {},
		removeEventListener() {}
	}));
});

afterEach(async () => {
	vi.unstubAllGlobals();
	if (component) await unmount(component);
	component = undefined;
	document.body.replaceChildren();
});

describe('threads overview owner', () => {
	it('greets a signed-out visitor who has no session yet', () => {
		mountOverview((support) => support.conversation.setUserId(null));

		expect(document.body.textContent).toContain(en.support.greeting.hi);
	});

	it('waits while the session is still unknown', () => {
		mountOverview(() => {});

		expect(document.body.textContent).not.toContain(en.support.greeting.hi);
	});

	it('says where a refused link opens until a conversation starts', () => {
		let support!: SupportContext;
		mountOverview((mounted) => {
			support = mounted;
			support.conversation.setUserId(null);
			support.navigation.refuseLink();
		});

		expect(document.body.textContent).toContain(en.support.thread.other_browser);

		const start = Array.from(document.querySelectorAll('button')).find((button) =>
			button.textContent?.includes(en.support.button.start_new_conversation)
		);
		start!.click();
		flushSync();
		expect(document.body.textContent).not.toContain(en.support.thread.other_browser);
	});
});
