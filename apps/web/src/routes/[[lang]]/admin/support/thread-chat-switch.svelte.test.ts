import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import type * as Svelte from 'svelte';
import type * as ConvexSvelte from 'convex-svelte';
import { ConvexClient } from 'convex/browser';
import { getFunctionName, type FunctionReference } from 'convex/server';
import type * as FileUploader from '#lib/chat/core/file-uploader.js';
import type { AttachmentUploadResult } from '#lib/chat/core/file-uploader.js';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('svelte/reactivity', () => import('#lib/chat/ui/test-fixtures/client-reactivity.ts'));
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));
vi.mock('$app/state', () => import('./test-fixtures/page-state.svelte.ts'));
vi.mock('$app/env', () => ({ browser: true, dev: true, building: false, version: 'test-build' }));
vi.mock('$app/navigation', async () => {
	const { page } = await import('./test-fixtures/page-state.svelte.ts');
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
const impersonation = vi.hoisted(() => ({ requests: [] as Array<{ userId: string }> }));
vi.mock('#lib/auth-client.js', () => ({
	authClient: {
		useSession: () => ({ subscribe: () => () => {} }),
		admin: {
			checkRolePermission: () => true,
			impersonateUser: (request: { userId: string }) => {
				impersonation.requests.push({ userId: request.userId });
				return new Promise(() => {});
			}
		}
	}
}));
const threads = [
	{ _id: 'thread-a', userId: 'user-a', userName: 'Ada', userEmail: 'ada@example.test' },
	{ _id: 'thread-b', userId: 'user-b', userName: 'Bea', userEmail: 'bea@example.test' }
];
vi.mock('convex-svelte', async (importOriginal) => ({
	...(await importOriginal<typeof ConvexSvelte>()),
	// The thread details name each thread's account, the only impersonation target.
	useQuery: (query: FunctionReference<'query'>, args: () => { threadId?: string }) => ({
		get data() {
			if (getFunctionName(query) !== 'admin/support/queries:getThreadForAdmin') return undefined;
			const thread = threads.find(({ _id }) => _id === args().threadId);
			return thread && { _id: thread._id, userId: thread.userId, user: { id: thread.userId } };
		}
	}),
	usePaginatedQuery: () => ({
		results: threads,
		status: 'Exhausted',
		isLoading: false,
		error: undefined,
		loadMore: () => false
	})
}));
const media = vi.hoisted(() => ({ sm: false, lg: false, xl: false }));
vi.mock('#lib/hooks/use-media.svelte.ts', () => ({ useMedia: () => media }));
vi.mock('@repo/ui/src/hooks/use-haptic.svelte.ts', () => ({ haptic: { trigger: vi.fn() } }));
vi.mock('svelte-sonner', () => ({ toast: { error: vi.fn() } }));
vi.mock('#lib/components/SEOHead.svelte', () => ({ default: () => {} }));
vi.mock('@repo/ui/src/components/ui/drawer/index.ts', () => ({
	Root: () => {},
	Content: () => {}
}));
vi.mock('@repo/ui/src/components/ui/sheet/index.ts', () => ({ Root: () => {}, Content: () => {} }));
const threadList = vi.hoisted(() => ({ select: (_threadId: string) => {} }));
vi.mock('./thread-list.svelte', () => ({
	default: (_anchor: unknown, props: { onThreadSelect: (threadId: string) => void }) => {
		threadList.select = (threadId) => props.onThreadSelect(threadId);
	}
}));
vi.mock('./thread-details.svelte', () => ({ default: () => {} }));
vi.mock('#lib/chat/ui/ChatMessages.svelte', () => ({ default: () => {} }));
vi.mock('#lib/media/process-image.js', () => ({
	processImage: async (source: Blob) => ({
		blob: source,
		mimeType: source.type,
		width: 1,
		height: 1,
		passthrough: true
	})
}));
const transfers = vi.hoisted(
	() =>
		[] as Array<{
			signal: AbortSignal;
			settle: (result: AttachmentUploadResult) => void;
			fail: (error: Error) => void;
		}>
);
vi.mock('#lib/chat/core/file-uploader.js', async (importOriginal) => ({
	...(await importOriginal<typeof FileUploader>()),
	uploadFileWithProgress: (
		_blob: Blob,
		_filename: string,
		_onProgress: unknown,
		_config: unknown,
		_dimensions: unknown,
		signal: AbortSignal
	) => {
		const transfer = Promise.withResolvers<AttachmentUploadResult>();
		transfers.push({ signal, settle: transfer.resolve, fail: transfer.reject });
		return transfer.promise;
	}
}));

import { api } from '@repo/backend/convex/_generated/api.js';
import { ChatAttachmentStore } from '#lib/chat/core/chat-attachment-store.svelte.ts';
import { ChatConversation } from '#lib/chat/core/chat-session-port.svelte.ts';
import { chatComposerFor } from '#lib/chat/ui/chat-composer.svelte.ts';
import { clearPersistedChatState } from '#lib/chat/core/chat-persisted-state.ts';
import ChatTestProvider from '#lib/chat/ui/test-fixtures/ChatTestProvider.svelte';
import { page } from './test-fixtures/page-state.svelte.ts';
import AdminSupportPageHarness, {
	adminSupportPage
} from './test-fixtures/admin-support-page-harness.svelte';

const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const layouts = [
	{ layout: 'phone', sm: false, lg: false, xl: false },
	{ layout: 'two panes', sm: true, lg: true, xl: false },
	{ layout: 'three panes', sm: true, lg: true, xl: true }
];

let component: ReturnType<typeof mount> | undefined;
let client: ConvexClient;

beforeEach(() => {
	client = new ConvexClient('https://chat-test.convex.cloud', { disabled: true });
	localStorage.clear();
	transfers.length = 0;
	impersonation.requests.length = 0;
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

function storeImages(images: Record<string, string>) {
	localStorage.setItem(
		'attachments:admin-support',
		JSON.stringify(
			Object.fromEntries(
				Object.entries(images).map(([threadId, name]) => [
					threadId,
					[
						{
							id: `stored-${name}`,
							type: 'file',
							name,
							size: 1,
							mimeType: 'image/gif',
							url: PIXEL,
							fileId: `file-${name}`,
							savedAt: Date.now()
						}
					]
				])
			)
		)
	);
}

async function mountPage(layout: { sm: boolean; lg: boolean; xl: boolean }, threadId: string) {
	Object.assign(media, layout);
	page.url = new URL(`https://example.com/en/admin/support?thread=${threadId}`);
	const contentProps = {};
	component = mount(ChatTestProvider<typeof contentProps>, {
		target: document.body,
		props: { client, content: AdminSupportPageHarness, contentProps }
	});
	await tick();
	return adminSupportPage.activeUploads!;
}

async function openThread(threadId: string) {
	flushSync(() => {
		page.url = new URL(`https://example.com/en/admin/support?thread=${threadId}`);
	});
	await tick();
}

async function goBackToList() {
	document.querySelector<HTMLButtonElement>('button[aria-label="Go back"]')!.click();
	await vi.waitFor(() => expect(document.querySelector('textarea')).toBeNull());
	expect(page.url.searchParams.has('thread')).toBe(false);
}

function chips() {
	return [...document.querySelectorAll<HTMLElement>('[data-testid="attachment-chip"]')].map(
		(chip) => ({
			name: chip.textContent?.trim(),
			uploading: chip.querySelector('[role="progressbar"]') !== null
		})
	);
}

function pick(file: File) {
	const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
	Object.defineProperty(input, 'files', { value: [file], configurable: true });
	input.dispatchEvent(new Event('change', { bubbles: true }));
}

async function startUpload() {
	pick(new File(['notes'], 'notes.txt', { type: 'text/plain' }));
	await vi.waitFor(() => expect(transfers).toHaveLength(1));
	await vi.waitFor(() => expect(chips()).toEqual([{ name: 'notes.txt', uploading: true }]));
}

function expectUploadRunning(activeUploads: { any: boolean }) {
	expect(transfers[0]!.signal.aborted).toBe(false);
	expect(activeUploads.any).toBe(true);
}

async function finishUploadAndReturn(activeUploads: { any: boolean }, returnToA: () => unknown) {
	expectUploadRunning(activeUploads);
	transfers[0]!.settle({ fileId: 'file-notes', url: 'https://files.example/notes.txt' });
	await vi.waitFor(() => expect(activeUploads.any).toBe(false));
	await returnToA();
	await vi.waitFor(() => expect(chips()).toEqual([{ name: 'notes.txt', uploading: false }]));
	expect(new ChatAttachmentStore('admin-support').readThread('thread-a')).toMatchObject([
		{
			name: 'notes.txt',
			url: 'https://files.example/notes.txt',
			uploadState: { status: 'success', fileId: 'file-notes' }
		}
	]);
}

it.each(layouts)(
	'finishes an upload for its thread when the admin opens another thread meanwhile ($layout)',
	async (layout) => {
		storeImages({ 'thread-b': 'bravo.gif' });
		const activeUploads = await mountPage(layout, 'thread-a');
		await startUpload();

		await openThread('thread-b');
		expectUploadRunning(activeUploads);
		await vi.waitFor(() => expect(chips()).toEqual([{ name: 'bravo.gif', uploading: false }]));

		await finishUploadAndReturn(activeUploads, () => openThread('thread-a'));
	}
);

it('finishes an upload for its thread when the admin goes back to the list and opens another thread (phone)', async () => {
	storeImages({ 'thread-b': 'bravo.gif' });
	const activeUploads = await mountPage(layouts[0]!, 'thread-a');
	await startUpload();

	await goBackToList();
	expectUploadRunning(activeUploads);
	threadList.select('thread-b');
	await vi.waitFor(() => expect(chips()).toEqual([{ name: 'bravo.gif', uploading: false }]));

	await finishUploadAndReturn(activeUploads, () => threadList.select('thread-a'));
});

it('cancels an upload when the admin leaves the support page from the list', async () => {
	const activeUploads = await mountPage(layouts[0]!, 'thread-a');
	await startUpload();
	await goBackToList();

	await unmount(component!);
	component = undefined;

	expect(transfers[0]!.signal.aborted).toBe(true);
	expect(activeUploads.any).toBe(false);
});

it.each([
	{ end: 'the admin signs out', endSession: () => clearPersistedChatState() },
	{
		end: 'the session ends in another tab',
		endSession: () =>
			window.dispatchEvent(
				new StorageEvent('storage', { key: 'chat:session-ended', newValue: 'ended' })
			)
	}
])('cancels an upload of a thread the admin left when $end', async ({ endSession }) => {
	const activeUploads = await mountPage(layouts[1]!, 'thread-a');
	await startUpload();
	await openThread('thread-b');

	flushSync(endSession);
	await tick();

	expect(transfers[0]!.signal.aborted).toBe(true);
	expect(activeUploads.any).toBe(false);
	await openThread('thread-a');
	expect(chips()).toEqual([]);
});

it('closes the attachment preview of a thread when the admin returns to another thread', async () => {
	storeImages({ 'thread-a': 'alpha.gif', 'thread-b': 'bravo.gif' });
	await mountPage(layouts[1]!, 'thread-b');
	const title = () =>
		document.querySelector('[data-slot="attachment-preview-title"]')?.textContent?.trim();
	await vi.waitFor(() => expect(chips()).toEqual([{ name: 'bravo.gif', uploading: false }]));
	await openThread('thread-a');
	await vi.waitFor(() => expect(chips()).toEqual([{ name: 'alpha.gif', uploading: false }]));
	document.querySelector<HTMLElement>('[data-testid="attachment-chip"]')!.click();
	await vi.waitFor(() => expect(title()).toBe('alpha.gif'));

	await openThread('thread-b');

	await vi.waitFor(() => expect(chips()).toEqual([{ name: 'bravo.gif', uploading: false }]));
	expect(title()).toBeUndefined();
});

const textarea = () => document.querySelector<HTMLTextAreaElement>('textarea')!;
const sendButton = () => document.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!;
const nextTask = () => new Promise((resolve) => setTimeout(resolve));

async function type(value: string) {
	textarea().value = value;
	textarea().dispatchEvent(new Event('input', { bubbles: true }));
	await tick();
}

function storedDrafts(): Record<string, string> {
	return JSON.parse(localStorage.getItem('drafts:admin-support') ?? '{}');
}

function sentReplies() {
	const reply = getFunctionName(api.admin.support.mutations.sendAdminReply);
	return vi
		.mocked(client.mutation)
		.mock.calls.filter(([reference]) => getFunctionName(reference) === reply)
		.map(([, args]) => {
			const { threadId, prompt } = args as { threadId: string; prompt: string };
			return { threadId, prompt };
		});
}

it.each(layouts)(
	'sends the text written for a thread to that thread, also right after the admin opens another one ($layout)',
	async (layout) => {
		clearPersistedChatState();
		vi.spyOn(client, 'mutation').mockResolvedValue(null);
		await mountPage(layout, 'thread-a');
		const openFromList = async (threadId: string) => {
			if (layout.layout === 'phone') await goBackToList();
			threadList.select(threadId);
			await nextTask();
		};
		await type('for Ada');

		await openFromList('thread-b');

		textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		await tick();
		expect(sentReplies()).toEqual([]);
		expect(textarea().value).toBe('');
		expect(sendButton().disabled).toBe(true);

		await type('for Bea');
		sendButton().click();
		await tick();
		expect(sentReplies()).toEqual([{ threadId: 'thread-b', prompt: 'for Bea' }]);
		expect(storedDrafts()).toEqual({ 'thread-a': 'for Ada' });

		await openFromList('thread-a');

		expect(textarea().value).toBe('for Ada');
		textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		await tick();
		expect(sentReplies()).toEqual([
			{ threadId: 'thread-b', prompt: 'for Bea' },
			{ threadId: 'thread-a', prompt: 'for Ada' }
		]);
		expect(storedDrafts()).toEqual({});
	}
);

it.each(layouts)(
	'sends the text to its own thread when the send and the switch to another thread fall into one call ($layout)',
	async (layout) => {
		clearPersistedChatState();
		vi.spyOn(client, 'mutation').mockResolvedValue(null);
		await mountPage(layout, 'thread-b');
		await type('for Bea');
		await openThread('thread-a');
		await type('for Ada');
		await nextTask();

		page.url = new URL('https://example.com/en/admin/support?thread=thread-b');
		sendButton().click();
		await nextTask();

		expect(sentReplies()).toEqual([{ threadId: 'thread-a', prompt: 'for Ada' }]);
		expect(storedDrafts()).toEqual({ 'thread-b': 'for Bea' });
		expect(textarea().value).toBe('for Bea');
		await openThread('thread-a');
		expect(textarea().value).toBe('');
	}
);

it.each(layouts)(
	'shows another thread ready to impersonate while one impersonation is pending ($layout)',
	async (layout) => {
		await mountPage(layout, 'thread-a');
		const impersonate = () =>
			document.querySelector<HTMLButtonElement>('[data-testid="admin-support-impersonate"]')!;
		impersonate().click();
		await vi.waitFor(() => expect(impersonate().disabled).toBe(true));
		expect(impersonation.requests).toEqual([{ userId: 'user-a' }]);

		await openThread('thread-b');

		await vi.waitFor(() => expect(document.body.textContent).toContain('bea@example.test'));
		expect(impersonate().disabled).toBe(false);
		impersonate().click();
		await vi.waitFor(() =>
			expect(impersonation.requests).toEqual([{ userId: 'user-a' }, { userId: 'user-b' }])
		);
	}
);

function heldIn(threadId: string) {
	return chatComposerFor('admin-support', { storeFiles: true }).attachmentsOf(
		new ChatConversation(threadId)
	);
}

function localCopies(threadId: string) {
	return heldIn(threadId).flatMap((attachment) =>
		attachment.type === 'file' && (attachment.file || attachment.preview?.startsWith('blob:'))
			? [attachment.name]
			: []
	);
}

it('keeps only the stored reference of an upload that finishes in a thread the admin left', async () => {
	const activeUploads = await mountPage(layouts[1]!, 'thread-a');
	await startUpload();
	await openThread('thread-b');
	expect(localCopies('thread-a')).toEqual(['notes.txt']);

	transfers[0]!.settle({ fileId: 'file-notes', url: 'https://files.example/notes.txt' });
	await vi.waitFor(() => expect(activeUploads.any).toBe(false));

	expect(localCopies('thread-a')).toEqual([]);
	expect(heldIn('thread-a')).toMatchObject([
		{ name: 'notes.txt', url: 'https://files.example/notes.txt' }
	]);
	await openThread('thread-a');
	await vi.waitFor(() => expect(chips()).toEqual([{ name: 'notes.txt', uploading: false }]));
});

it('revokes the local preview of a finished image when the admin leaves its thread', async () => {
	const activeUploads = await mountPage(layouts[1]!, 'thread-a');
	pick(new File([new Uint8Array([71, 73, 70])], 'photo.gif', { type: 'image/gif' }));
	await vi.waitFor(() => expect(transfers).toHaveLength(1));
	transfers[0]!.settle({ fileId: 'file-photo', url: PIXEL });
	await vi.waitFor(() => expect(activeUploads.any).toBe(false));
	await vi.waitFor(() => expect(chips()).toMatchObject([{ uploading: false }]));
	expect(URL.revokeObjectURL).not.toHaveBeenCalled();

	await openThread('thread-b');

	expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:http://localhost/attachment');
	expect(localCopies('thread-a')).toEqual([]);
});

it('retries a failed upload of a thread the admin left after the return', async () => {
	const activeUploads = await mountPage(layouts[1]!, 'thread-a');
	await startUpload();
	await openThread('thread-b');

	transfers[0]!.fail(new Error('network down'));
	await vi.waitFor(() => expect(activeUploads.any).toBe(false));
	await openThread('thread-a');
	await vi.waitFor(() => expect(chips()).toHaveLength(1));
	document.querySelector<HTMLElement>('[data-testid="attachment-chip"]')!.click();

	await vi.waitFor(() => expect(transfers).toHaveLength(2));
	await vi.waitFor(() => expect(chips()).toEqual([{ name: 'notes.txt', uploading: true }]));
});
