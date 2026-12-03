import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import type * as Svelte from 'svelte';
import { ConvexClient } from 'convex/browser';
import type * as FileUploader from '#lib/chat/core/file-uploader.js';
import type { AttachmentUploadResult } from '#lib/chat/core/file-uploader.js';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('svelte/reactivity', () => import('#lib/chat/ui/test-fixtures/client-reactivity.ts'));
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));
vi.mock('$app/state', () => import('./test-fixtures/page-state.svelte.ts'));
vi.mock('$app/env', () => ({ browser: true, dev: true, building: false, version: 'test-build' }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), afterNavigate: vi.fn() }));
vi.mock('$app/paths', () => ({ resolve: (path: string) => path }));
vi.mock('runed/kit', () => ({
	useSearchParams: () => ({ mode: 'all', status: 'open', search: '' })
}));
vi.mock('#lib/auth-client.js', () => ({
	authClient: {
		useSession: () => ({ subscribe: () => () => {} }),
		admin: { checkRolePermission: () => false }
	}
}));
const media = vi.hoisted(() => ({ sm: false, lg: false, xl: false }));
vi.mock('#lib/hooks/use-media.svelte.ts', () => ({ useMedia: () => media }));
vi.mock('#lib/hooks/use-haptic.svelte.ts', () => ({ haptic: { trigger: vi.fn() } }));
vi.mock('svelte-sonner', () => ({ toast: { error: vi.fn() } }));
vi.mock('#lib/components/SEOHead.svelte', () => ({ default: () => {} }));
vi.mock('#lib/components/ui/drawer/index.js', () => ({ Root: () => {}, Content: () => {} }));
vi.mock('#lib/components/ui/sheet/index.js', () => ({ Root: () => {}, Content: () => {} }));
vi.mock('./thread-list.svelte', () => ({ default: () => {} }));
vi.mock('./thread-details.svelte', () => ({ default: () => {} }));
vi.mock('#lib/chat/ui/ChatMessages.svelte', () => ({ default: () => {} }));
vi.mock('#lib/chat/ui/ChatAttachments.svelte', async () => ({
	default: (await import('#lib/chat/ui/test-fixtures/CapturedChatAttachments.svelte')).default
}));
const transfers = vi.hoisted(
	() => [] as Array<{ signal: AbortSignal; settle: (result: AttachmentUploadResult) => void }>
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
		transfers.push({ signal, settle: transfer.resolve });
		return transfer.promise;
	}
}));

import ChatTestProvider from '#lib/chat/ui/test-fixtures/ChatTestProvider.svelte';
import { capturedAttachments } from '#lib/chat/ui/test-fixtures/CapturedChatAttachments.svelte';
import { page } from './test-fixtures/page-state.svelte.ts';
import AdminSupportPageHarness, {
	adminSupportPage
} from './test-fixtures/admin-support-page-harness.svelte';

let component: ReturnType<typeof mount> | undefined;
let client: ConvexClient;

beforeEach(() => {
	client = new ConvexClient('https://chat-test.convex.cloud', { disabled: true });
	localStorage.clear();
	transfers.length = 0;
	vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:http://localhost/attachment');
	vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
});

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	capturedAttachments.props = undefined;
	await client.close();
	document.body.replaceChildren();
	vi.restoreAllMocks();
});

async function openThread(threadId: string) {
	capturedAttachments.props = undefined;
	flushSync(() => {
		page.url = new URL(`https://example.com/en/admin/support?thread=${threadId}`);
	});
	await tick();
}

function pick(file: File) {
	const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
	Object.defineProperty(input, 'files', { value: [file], configurable: true });
	input.dispatchEvent(new Event('change', { bubbles: true }));
}

it.each([
	{ layout: 'phone', sm: false, lg: false, xl: false },
	{ layout: 'two panes', sm: true, lg: true, xl: false },
	{ layout: 'three panes', sm: true, lg: true, xl: true }
])(
	'finishes an upload for its thread when the admin opens another thread meanwhile ($layout)',
	async ({ sm, lg, xl }) => {
		Object.assign(media, { sm, lg, xl });
		page.url = new URL('https://example.com/en/admin/support?thread=thread-a');
		const contentProps = {};
		component = mount(ChatTestProvider<typeof contentProps>, {
			target: document.body,
			props: { client, content: AdminSupportPageHarness, contentProps }
		});
		await tick();
		const activeUploads = adminSupportPage.activeUploads!;
		pick(new File(['notes'], 'notes.txt', { type: 'text/plain' }));
		await vi.waitFor(() => expect(transfers).toHaveLength(1));
		await tick();
		expect(capturedAttachments.props?.attachments).toMatchObject([{ name: 'notes.txt' }]);

		await openThread('thread-b');

		expect(transfers[0]!.signal.aborted).toBe(false);
		expect(activeUploads.any).toBe(true);
		expect(capturedAttachments.props?.attachments ?? []).toEqual([]);

		transfers[0]!.settle({ fileId: 'file-notes', url: 'https://files.example/notes.txt' });
		await vi.waitFor(() => expect(activeUploads.any).toBe(false));
		await openThread('thread-a');

		expect(capturedAttachments.props?.attachments).toMatchObject([
			{ name: 'notes.txt', uploadState: { status: 'success', fileId: 'file-notes' } }
		]);
	}
);
