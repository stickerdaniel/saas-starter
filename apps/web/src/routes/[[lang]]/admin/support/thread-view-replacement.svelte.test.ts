import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import type * as Svelte from 'svelte';
import type * as ConvexSvelte from 'convex-svelte';
import { ConvexClient } from 'convex/browser';
import type * as FileUploader from '#lib/chat/core/file-uploader.js';
import type { AttachmentUploadResult } from '#lib/chat/core/file-uploader.js';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('svelte/reactivity', () => import('#lib/chat/ui/test-fixtures/client-reactivity.ts'));
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));
vi.mock('$app/state', () => import('./test-fixtures/viewport-state.svelte.ts'));
vi.mock('$app/env', () => ({ browser: true, dev: true, building: false, version: 'test-build' }));
vi.mock('$app/navigation', async () => {
	const { page } = await import('./test-fixtures/viewport-state.svelte.ts');
	return {
		goto: async (url: string) => {
			page.url = new URL(url, page.url);
		},
		afterNavigate: vi.fn()
	};
});
vi.mock('$app/paths', () => ({ resolve: (path: string) => path }));
vi.mock('runed/kit', () => ({
	useSearchParams: () => ({ mode: 'all', status: 'open', search: '' })
}));
vi.mock('#lib/auth-client.js', () => ({
	authClient: {
		useSession: () => ({ subscribe: () => () => {} }),
		admin: { checkRolePermission: () => true, impersonateUser: () => new Promise(() => {}) }
	}
}));
vi.mock('convex-svelte', async (importOriginal) => ({
	...(await importOriginal<typeof ConvexSvelte>()),
	usePaginatedQuery: () => ({
		results: [],
		status: 'Exhausted',
		isLoading: false,
		error: undefined,
		loadMore: () => false
	})
}));
vi.mock('#lib/hooks/use-media.svelte.ts', async () => {
	const { media } = await import('./test-fixtures/viewport-state.svelte.ts');
	return { useMedia: () => media };
});
vi.mock('@repo/ui/src/hooks/use-haptic.svelte.ts', () => ({ haptic: { trigger: vi.fn() } }));
vi.mock('svelte-sonner', () => ({ toast: { error: vi.fn() } }));
vi.mock('#lib/components/SEOHead.svelte', () => ({ default: () => {} }));
vi.mock('@repo/ui/src/components/ui/drawer/index.ts', () => ({
	Root: () => {},
	Content: () => {}
}));
vi.mock('@repo/ui/src/components/ui/sheet/index.ts', () => ({ Root: () => {}, Content: () => {} }));
vi.mock('./thread-list.svelte', () => ({ default: () => {} }));
vi.mock('./thread-details.svelte', () => ({ default: () => {} }));
vi.mock('#lib/chat/ui/ChatMessages.svelte', () => ({ default: () => {} }));
const transfers = vi.hoisted(
	() =>
		[] as Array<{
			name: string;
			signal: AbortSignal;
			settle: (result: AttachmentUploadResult) => void;
		}>
);
vi.mock('#lib/chat/core/file-uploader.js', async (importOriginal) => ({
	...(await importOriginal<typeof FileUploader>()),
	uploadFileWithProgress: (
		_blob: Blob,
		name: string,
		_onProgress: unknown,
		_api: unknown,
		_dimensions: unknown,
		signal: AbortSignal
	) => {
		const transfer = Promise.withResolvers<AttachmentUploadResult>();
		transfers.push({ name, signal, settle: transfer.resolve });
		return transfer.promise;
	}
}));

import ChatTestProvider from '#lib/chat/ui/test-fixtures/ChatTestProvider.svelte';
import { media, page } from './test-fixtures/viewport-state.svelte.ts';
import AdminSupportPage from './+page.svelte';

const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const FILES = 'attachments:admin-support';
const DRAFTS = 'drafts:admin-support';

let component: ReturnType<typeof mount> | undefined;
let client: ConvexClient;

beforeEach(() => {
	client = new ConvexClient('https://chat-test.convex.cloud', { disabled: true });
	localStorage.clear();
	transfers.length = 0;
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		}
	);
	vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:http://localhost/attachment');
	vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
});

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	await client.close();
	document.body.replaceChildren();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function storedFile(name: string) {
	return {
		id: `stored-${name}`,
		type: 'file',
		name,
		size: 1,
		mimeType: 'image/gif',
		url: PIXEL,
		fileId: `file-${name}`,
		savedAt: Date.now()
	};
}

function chips() {
	return [...document.querySelectorAll<HTMLElement>('[data-testid="attachment-chip"]')].map(
		(chip) => chip.textContent?.trim()
	);
}

function composerText() {
	return document.querySelector('textarea')?.value;
}

function storedNames(threadId: string) {
	const record = JSON.parse(localStorage.getItem(FILES) ?? '{}') as Record<
		string,
		Array<{ name: string }>
	>;
	return (record[threadId] ?? []).map((attachment) => attachment.name);
}

async function openPage(threadId: string, layout: typeof media) {
	flushSync(() => Object.assign(media, layout));
	page.url = new URL(`https://example.com/en/admin/support?thread=${threadId}`);
	component = mount(ChatTestProvider<Record<string, never>>, {
		target: document.body,
		props: { client, content: AdminSupportPage, contentProps: {} }
	});
	await tick();
}

async function upload(name: string) {
	const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
	Object.defineProperty(input, 'files', {
		value: [new File([name], name, { type: 'text/plain' })],
		configurable: true
	});
	input.dispatchEvent(new Event('change', { bubbles: true }));
	await vi.waitFor(() => expect(transfers.map((transfer) => transfer.name)).toContain(name));
}

function finish(name: string) {
	transfers
		.find((transfer) => transfer.name === name)!
		.settle({ fileId: `file-${name}`, url: `https://files.example/${name}` });
}

const TWO_PANES = { sm: true, lg: true, xl: false };

describe('admin support thread view replacement', () => {
	it('shows the stored file of the thread an admin opens next, and a later upload adds to it', async () => {
		localStorage.setItem(
			FILES,
			JSON.stringify({
				'switch-a': [storedFile('alpha.gif')],
				'switch-b': [storedFile('bravo.gif')]
			})
		);
		await openPage('switch-b', TWO_PANES);
		await vi.waitFor(() => expect(chips()).toEqual(['bravo.gif']));

		flushSync(() => {
			page.url = new URL('https://example.com/en/admin/support?thread=switch-a');
		});
		await tick();

		expect(chips()).toEqual(['alpha.gif']);

		await upload('notes.txt');
		finish('notes.txt');
		await vi.waitFor(() => expect(storedNames('switch-a')).toEqual(['alpha.gif', 'notes.txt']));
		expect(chips()).toEqual(['alpha.gif', 'notes.txt']);
	});

	it.each([
		{ edge: '1280 px', before: TWO_PANES, after: { sm: true, lg: true, xl: true }, thread: 'wide' },
		{
			edge: '1024 px',
			before: { sm: true, lg: false, xl: false },
			after: TWO_PANES,
			thread: 'narrow'
		}
	])(
		'keeps the text, the files and a running upload of the open thread when the window crosses $edge',
		async ({ before, after, thread }) => {
			localStorage.setItem(FILES, JSON.stringify({ [thread]: [storedFile('gamma.gif')] }));
			localStorage.setItem(DRAFTS, JSON.stringify({ [thread]: 'draft text' }));
			await openPage(thread, before);
			await vi.waitFor(() => expect(chips()).toEqual(['gamma.gif']));
			expect(composerText()).toBe('draft text');
			await upload('running.txt');

			flushSync(() => Object.assign(media, after));
			await tick();

			expect({
				text: composerText(),
				chips: chips(),
				aborted: transfers[0]!.signal.aborted
			}).toEqual({ text: 'draft text', chips: ['gamma.gif', 'running.txt'], aborted: false });

			finish('running.txt');
			await upload('later.txt');
			finish('later.txt');
			await vi.waitFor(() =>
				expect(storedNames(thread)).toEqual(['gamma.gif', 'running.txt', 'later.txt'])
			);
			expect(chips()).toEqual(['gamma.gif', 'running.txt', 'later.txt']);
		}
	);
});
