import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type * as Svelte from 'svelte';
import type { ComponentProps } from 'svelte';
import en from '@repo/product-config/src/i18n/en.json';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));
vi.mock('@tolgee/svelte', async () => {
	const { translation } =
		await import('../../../routes/[[lang]]/admin/support/test-fixtures/translation');
	return { getTranslate: () => ({ t: translation }) };
});
vi.mock('$app/state', () => ({ page: { data: { lang: 'en' } } }));
vi.mock('$app/paths', () => ({ resolve: (path: string) => path }));
vi.mock('@repo/ui/src/hooks/use-haptic.svelte.ts', () => ({ haptic: { trigger: vi.fn() } }));
vi.mock('@formkit/auto-animate', () => ({ default: vi.fn() }));
const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock('svelte-sonner', () => ({ toast }));

import { useDictionary } from '../../../routes/[[lang]]/admin/support/test-fixtures/translation';
import ThreadListHost from './test-fixtures/ThreadListHost.svelte';

const threads = Array.from({ length: 12 }, (_, index) => ({
	id: `thread-${index}`,
	label: `Thread ${index}`,
	url: `/en/app/ai-chat?thread=thread-${index}`,
	isActive: index === 0
}));

let component: ReturnType<typeof mount> | undefined;

function renderList(props: Partial<ComponentProps<typeof ThreadListHost>> = {}) {
	component = mount(ThreadListHost, { target: document.body, props: { threads, ...props } });
	flushSync();
}

const labels = () => [...document.querySelectorAll('a')].map((link) => link.textContent?.trim());
const buttonNamed = (name: string) =>
	[...document.querySelectorAll('button')].find(
		(button) => (button.getAttribute('aria-label') ?? button.textContent?.trim()) === name
	);
const optionsOf = (title: string) => buttonNamed(`Options for ${title}`);
const titleField = () => document.querySelector<HTMLInputElement>('[aria-label="Chat name"]');
const question = () => document.querySelector('[role="alertdialog"]');

function press(target: Element, key: string) {
	const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
	target.dispatchEvent(event);
	flushSync();
	return event;
}

async function choose(title: string, item: 'Rename' | 'Delete') {
	optionsOf(title)!.focus();
	press(optionsOf(title)!, 'Enter');
	const entry = await vi.waitFor(() => {
		const found = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
			(element) => element.textContent?.trim() === item
		);
		expect(found).toBeDefined();
		return found!;
	});
	entry.click();
	flushSync();
}

async function startRename(title: string, value: string) {
	await choose(title, 'Rename');
	await vi.waitFor(() => expect(document.activeElement).toBe(titleField()));
	expect(titleField()!.value).toBe(title);
	titleField()!.value = value;
	return titleField()!;
}

async function askToDelete(title: string) {
	await choose(title, 'Delete');
	await vi.waitFor(() => expect(question()).not.toBeNull());
}

beforeEach(() => {
	useDictionary(en);
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		}
	);
});

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.replaceChildren();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	toast.error.mockReset();
});

// The owning query pages threads on the server, so the list renders every loaded
// thread and offers more only when the backend reports another page.
describe('sidebar thread list', () => {
	it('renders every loaded thread and requests the next page from Show more', () => {
		const onShowMore = vi.fn();
		renderList({ hasMore: true, onShowMore });

		expect(labels()).toEqual(threads.map((thread) => thread.label));
		buttonNamed('Show more')!.click();
		expect(onShowMore).toHaveBeenCalledOnce();
	});

	it('offers no Show more when the backend has no further page', () => {
		renderList();

		expect(labels()).toHaveLength(threads.length);
		expect(buttonNamed('Show more')).toBeUndefined();
	});
});

describe('renaming a chat from its row', () => {
	it('saves the trimmed name on Enter and returns to the row', async () => {
		const rename = vi.fn(async () => {});
		renderList({ rename });

		press(await startRename('Thread 3', '  Trip to Lisbon '), 'Enter');

		await vi.waitFor(() => expect(labels()[3]).toBe('Trip to Lisbon'));
		expect(rename.mock.calls).toEqual([['thread-3', 'Trip to Lisbon']]);
		expect(titleField()).toBeNull();
		expect(document.activeElement).toBe(optionsOf('Trip to Lisbon'));
	});

	it('saves the name when the field loses the focus', async () => {
		const rename = vi.fn(async () => {});
		renderList({ rename });

		await startRename('Thread 3', 'Trip to Lisbon');
		document.querySelector('textarea')!.focus();

		await vi.waitFor(() => expect(labels()[3]).toBe('Trip to Lisbon'));
		expect(rename.mock.calls).toEqual([['thread-3', 'Trip to Lisbon']]);
		expect(document.activeElement).toBe(document.querySelector('textarea'));
	});

	it('keeps the name on Escape, which stays inside the field', async () => {
		const rename = vi.fn(async () => {});
		renderList({ rename });

		const escape = press(await startRename('Thread 3', 'Trip to Lisbon'), 'Escape');

		await vi.waitFor(() => expect(document.activeElement).toBe(optionsOf('Thread 3')));
		expect(escape.defaultPrevented).toBe(true);
		expect(rename).not.toHaveBeenCalled();
	});

	it.each(['Thread 3', '   '])('sends nothing for the name "%s"', async (value) => {
		const rename = vi.fn(async () => {});
		renderList({ rename });

		press(await startRename('Thread 3', value), 'Enter');

		await vi.waitFor(() => expect(document.activeElement).toBe(optionsOf('Thread 3')));
		expect(rename).not.toHaveBeenCalled();
	});

	it('reports a failed rename and shows the old name again', async () => {
		renderList({ rename: () => Promise.reject(new Error('offline')) });

		press(await startRename('Thread 3', 'Trip to Lisbon'), 'Enter');

		await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to rename chat'));
		expect(labels()[3]).toBe('Thread 3');
	});
});

describe('deleting a chat from its row', () => {
	it('deletes after the question and moves to the next chat', async () => {
		const remove = vi.fn(async () => {});
		renderList({ remove });

		await askToDelete('Thread 3');
		expect(question()!.textContent).toContain('Delete this chat?');
		expect(question()!.textContent).toContain(
			'“Thread 3” and all its messages are deleted for good.'
		);
		expect(remove).not.toHaveBeenCalled();
		buttonNamed('Delete chat')!.click();

		await vi.waitFor(() => expect(question()).toBeNull());
		expect(remove.mock.calls).toEqual([['thread-3']]);
		expect(labels()).not.toContain('Thread 3');
		await vi.waitFor(() => expect(document.activeElement).toBe(optionsOf('Thread 4')));
	});

	it('moves to the message field after the open chat is deleted', async () => {
		renderList();

		await askToDelete('Thread 0');
		buttonNamed('Delete chat')!.click();

		await vi.waitFor(() => expect(document.activeElement).toBe(document.querySelector('textarea')));
	});

	it('keeps the chat on Cancel and returns to its row', async () => {
		const remove = vi.fn(async () => {});
		renderList({ remove });

		await askToDelete('Thread 3');
		buttonNamed('Cancel')!.click();

		await vi.waitFor(() => expect(question()).toBeNull());
		await vi.waitFor(() => expect(document.activeElement).toBe(optionsOf('Thread 3')));
		expect(remove).not.toHaveBeenCalled();
	});

	it('reports a failed deletion, keeps the chat and offers another try', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const remove = vi.fn(() => Promise.reject(new Error('offline')));
		renderList({ remove });

		await askToDelete('Thread 3');
		buttonNamed('Delete chat')!.click();

		await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to delete chat'));
		expect(labels()).toContain('Thread 3');
		await vi.waitFor(() =>
			expect((buttonNamed('Delete chat') as HTMLButtonElement).disabled).toBe(false)
		);
		buttonNamed('Delete chat')!.click();
		expect(remove).toHaveBeenCalledTimes(2);
	});
});
