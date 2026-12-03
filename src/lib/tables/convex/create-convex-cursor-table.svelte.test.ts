import { afterEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type * as Svelte from 'svelte';
import type { ConvexClient } from 'convex/browser';
import { getFunctionName, type FunctionReference } from 'convex/server';
import type { ConvexCursorTableState } from './create-convex-cursor-table.svelte.ts';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));
vi.mock('$app/env', () => ({ browser: true, building: false }));
const routing = vi.hoisted(() => ({
	getUrl: () => new URL('https://example.com/users'),
	goto: vi.fn(async (_href: string) => {})
}));
vi.mock('$app/navigation', () => ({ goto: routing.goto }));
vi.mock('$app/state', () => ({
	page: {
		get url() {
			return routing.getUrl();
		}
	}
}));

import CursorTableHarness from './test-fixtures/CursorTableHarness.svelte';

let component: { table: ConvexCursorTableState<string, 'name', 'role'> } | undefined;

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.replaceChildren();
});

it('keeps the total through page navigation and updates it for changed filters', async () => {
	let url = $state.raw(new URL('https://example.com/users'));
	routing.getUrl = () => url;
	const results = new Map<string, unknown>();
	const pending: Array<() => void> = [];
	const resolve = (name: string, args: { cursor?: string; role: string }) =>
		name === 'test:count'
			? args.role === 'admin'
				? 0
				: 12
			: { items: ['user'], continueCursor: args.cursor ? null : 'last', isDone: !!args.cursor };
	const key = (name: string, args: unknown) => JSON.stringify([name, args]);
	const client = {
		disabled: false,
		closed: false,
		client: { localQueryResult: (name: string, args: unknown) => results.get(key(name, args)) },
		onUpdate: (
			query: FunctionReference<'query'>,
			args: { cursor?: string; role: string },
			callback: (value: unknown) => void
		) => {
			const name = getFunctionName(query);
			const queryKey = key(name, args);
			let active = true;
			// Convex drops the local result when its last subscriber leaves, then delivers
			// the server result asynchronously, even if that numeric result is unchanged.
			pending.push(() => {
				if (!active) return;
				const value = resolve(name, args);
				results.set(queryKey, value);
				callback(value);
			});
			return () => {
				active = false;
				results.delete(queryKey);
			};
		},
		query: async (query: FunctionReference<'query'>, args: { cursor?: string; role: string }) =>
			resolve(getFunctionName(query), args)
	};
	const deliver = () => {
		flushSync();
		for (const callback of pending.splice(0)) callback();
		flushSync();
	};

	component = mount(CursorTableHarness, {
		target: document.body,
		props: { client: client as unknown as ConvexClient }
	});
	deliver();
	expect(document.body.textContent).toContain('Page 1 of 12');
	expect(component.table.isUnfiltered).toBe(true);

	await component.table.goLast();
	flushSync();
	// SvelteKit commits the URL after Runed has already updated its local cache.
	flushSync(() => {
		url = new URL(routing.goto.mock.lastCall![0], url);
	});
	deliver();
	expect(document.body.textContent).toContain('Page 12 of 12');

	component.table.setFilter('role', 'admin');
	deliver();
	expect(component.table.totalCount).toBe(0);
	expect(component.table.hasLoadedCount).toBe(true);
	expect(component.table.isUnfiltered).toBe(false);
	expect(document.body.textContent).toContain('Page 1 of 1');
});

type ListArgs = { cursor?: string; role: string };

/** Three pages of one row each; every row carries the server version it was read at. */
function mountVersionedPages(href: string) {
	let url = $state.raw(new URL(href));
	routing.getUrl = () => url;
	const server = { version: 1 };
	const results = new Map<string, unknown>();
	const pending: Array<() => void> = [];
	const heldQueries: Array<() => void> = [];
	const pages: Record<string, { row: string; next: string | null }> = {
		'': { row: 'a', next: 'p2' },
		p2: { row: 'b', next: 'p3' },
		p3: { row: 'c', next: null }
	};
	const read = (name: string, args: ListArgs) => {
		if (name === 'test:count') return 3;
		const page = pages[args.cursor ?? '']!;
		return {
			items: [`${page.row}${server.version}`],
			continueCursor: page.next,
			isDone: page.next === null
		};
	};
	const key = (name: string, args: unknown) => JSON.stringify([name, args]);
	const client = {
		disabled: false,
		closed: false,
		client: { localQueryResult: (name: string, args: unknown) => results.get(key(name, args)) },
		onUpdate: (
			query: FunctionReference<'query'>,
			args: ListArgs,
			callback: (value: unknown) => void
		) => {
			const name = getFunctionName(query);
			let active = true;
			pending.push(() => {
				if (!active) return;
				const value = read(name, args);
				results.set(key(name, args), value);
				callback(value);
			});
			return () => {
				active = false;
				results.delete(key(name, args));
			};
		},
		query: (query: FunctionReference<'query'>, args: ListArgs) => {
			const value = read(getFunctionName(query), args);
			return new Promise((resolve) => heldQueries.push(() => resolve(value)));
		}
	};
	const deliver = () => {
		flushSync();
		for (const callback of pending.splice(0)) callback();
		flushSync();
	};
	const followNavigation = () => {
		flushSync(() => {
			url = new URL(routing.goto.mock.lastCall![0], url);
		});
	};
	component = mount(CursorTableHarness, {
		target: document.body,
		props: { client: client as unknown as ConvexClient }
	});
	deliver();
	return { server, heldQueries, deliver, followNavigation, table: component.table };
}

it('loads a revisited page again after its cached copy is dropped', async () => {
	const pages = mountVersionedPages('https://example.com/users');
	pages.table.goNext();
	pages.followNavigation();
	pages.deliver();
	pages.table.goNext();
	pages.followNavigation();
	pages.deliver();
	expect(pages.table.rows).toEqual(['c1']);

	pages.server.version = 2;
	pages.table.dropCachedPages();
	const back = pages.table.goPrevious();
	expect(pages.heldQueries).toHaveLength(0);
	await back;
	pages.followNavigation();
	expect(pages.table.rows).toEqual([]);
	pages.deliver();
	expect(pages.table.rows).toEqual(['b2']);
});

it('keeps pages read before a drop out of the cache', async () => {
	const pages = mountVersionedPages('https://example.com/users?page=3&cursor=p3');
	expect(pages.table.rows).toEqual(['c1']);

	const back = pages.table.goPrevious();
	flushSync();
	pages.server.version = 2;
	pages.table.dropCachedPages();
	for (const release of pages.heldQueries.splice(0)) release();
	await back;
	pages.followNavigation();
	pages.deliver();
	expect(pages.table.rows).toEqual(['b2']);

	await pages.table.goPrevious();
	pages.followNavigation();
	expect(pages.table.rows).toEqual(['a2']);
});
