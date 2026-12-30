import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import type * as Svelte from 'svelte';
import type * as SvelteReactivity from 'svelte/reactivity';
import { persisted } from './persisted.svelte.ts';
import { forgetRefusedWrites } from './refused-writes.ts';
import { blockStorage, fillStorage, storageFailures } from './testing/blocked-storage.ts';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../node_modules/svelte/src/index-client.js')
);
vi.mock('svelte/reactivity', () =>
	vi.importActual<typeof SvelteReactivity>(
		'../../../node_modules/svelte/src/reactivity/index-client.js'
	)
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));

const KEY = 'test:persisted';

let cleanup: (() => void) | undefined;
let restore: (() => void) | undefined;

afterEach(() => {
	cleanup?.();
	restore?.();
	cleanup = restore = undefined;
	localStorage.clear();
	sessionStorage.clear();
	forgetRefusedWrites();
});

describe.each(['local', 'session'] as const)('persisted in %sStorage', (storage) => {
	it.each(storageFailures)('keeps reactive state for the document with a %s', (failure) => {
		restore = blockStorage(storage, failure);
		const state = persisted<Record<string, string>>(KEY, {}, { storage });
		const seen: string[] = [];
		cleanup = $effect.root(() => {
			$effect(() => {
				seen.push(state.current.thread ?? '');
			});
		});
		flushSync();

		state.current = { thread: 'first' };
		flushSync();
		state.current.thread = 'second';
		flushSync();

		expect(state.current).toEqual({ thread: 'second' });
		expect(seen).toEqual(['', 'first', 'second']);
	});

	it.each(storageFailures)('shares a value between holders of a key with a %s', (failure) => {
		restore = blockStorage(storage, failure);
		const composer = persisted<Record<string, string>>(KEY, {}, { storage });
		const sender = persisted<Record<string, string>>(KEY, {}, { storage });

		composer.current = { thread: 'draft' };
		expect(sender.current).toEqual({ thread: 'draft' });
		expect(persisted(`${KEY}:other`, {}, { storage }).current).toEqual({});

		sender.current = {};
		expect(composer.current).toEqual({});
	});

	it('reads back what an earlier holder stored under the same key', () => {
		persisted(KEY, 0, { storage }).current = 5;

		expect(persisted(KEY, 0, { storage }).current).toBe(5);
	});

	describe('when the storage is full', () => {
		const store = () => (storage === 'local' ? localStorage : sessionStorage);

		it('starts with the stored value', () => {
			const serializer = { serialize: String, deserialize: (raw: string) => `read ${raw}` };
			store().setItem(KEY, 'anon_abc');
			fillStorage(storage);

			expect(persisted(KEY, 'initial', { storage, serializer }).current).toBe('read anon_abc');
		});

		it('starts with the initial value when the stored one is broken', () => {
			store().setItem(KEY, '{broken');
			fillStorage(storage);

			expect(persisted(KEY, 'initial', { storage }).current).toBe('initial');
		});

		it('keeps a longer value for the document and stores a shorter one', () => {
			store().setItem(KEY, '{"thread":"draft"}');
			fillStorage(storage);
			const state = persisted<Record<string, string>>(KEY, {}, { storage });

			state.current.thread = 'a longer draft';
			expect(state.current).toEqual({ thread: 'a longer draft' });

			state.current = {};
			expect(state.current).toEqual({});
			expect(persisted<Record<string, string>>(KEY, {}, { storage }).current).toEqual({});
		});

		it('lets go of a held value when the stored one is set again', () => {
			store().setItem(KEY, '{"thread":"draft"}');
			fillStorage(storage);
			const state = persisted<Record<string, string>>(KEY, {}, { storage });

			state.current = { thread: 'a longer draft' };
			state.current = { thread: 'draft' };

			expect(state.current).toEqual({ thread: 'draft' });
		});

		it('lets go of a held value when the stored one is emptied', () => {
			store().setItem(KEY, '{"thread":"draft"}');
			fillStorage(storage);
			const state = persisted<Record<string, string>>(KEY, {}, { storage });
			state.current.thread = 'a longer draft';

			store().setItem(KEY, '{}');

			expect(state.current).toEqual({});
		});

		it('keeps a held value gone when the stored one changes and returns', () => {
			store().setItem(KEY, '{}');
			fillStorage(storage);
			const state = persisted<Record<string, string>>(KEY, {}, { storage });
			state.current = { thread: 'a longer draft' };

			store().removeItem(KEY);
			expect(state.current).toEqual({});
			store().setItem(KEY, '{}');

			expect(state.current).toEqual({});
		});
	});
});
