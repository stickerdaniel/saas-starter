/**
 * An uploaded attachment survives a reload.
 *
 * The text a user left in the composer already comes back after a refresh, and
 * the file next to it used to be the one thing that did not, even though it was
 * on the server the whole time. Each test builds a second context over the same
 * storage: that is what a reloaded page is, a fresh context reading what the
 * last one left behind.
 */

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import type { ConvexClient } from 'convex/browser';
import { createChatSession } from '../__tests__/session-fixture';
import type { Attachment } from '@repo/backend/shared/chat/core/types.ts';

const uploadFileWithProgress = vi.fn();

vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));
vi.mock('svelte-sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('../core/file-uploader.js', () => ({
	uploadFileWithProgress: (...args: unknown[]) => uploadFileWithProgress(...args),
	UploadError: class UploadError extends Error {}
}));

// jsdom's localStorage lacks the standard methods runed's PersistedState needs
const storage = new Map<string, string>();
const localStorageMock: Storage = {
	getItem: (key: string) => storage.get(key) ?? null,
	setItem: (key: string, value: string) => storage.set(key, value),
	removeItem: (key: string) => storage.delete(key),
	clear: () => storage.clear(),
	get length() {
		return storage.size;
	},
	key: (index: number) => [...storage.keys()][index] ?? null
};

const { ChatUIContext } = await import('./chat-context.svelte.ts');
const { ChatComposer } = await import('./chat-composer.svelte.ts');
const { ChatAttachmentStore } = await import('../core/chat-attachment-store.svelte.ts');
const { clearPersistedChatState } = await import('../core/chat-persisted-state.ts');

let surface: string;

/** A transfer the test decides the outcome of. */
function pendingTransfer() {
	let settle!: (result: { url: string; fileId: string }) => void;
	let fail!: (error: unknown) => void;
	uploadFileWithProgress.mockImplementationOnce(
		() =>
			new Promise((resolve, reject) => {
				settle = resolve;
				fail = reject;
			})
	);
	return {
		succeed: (fileId = 'file-1') => settle({ url: `https://example.test/${fileId}`, fileId }),
		reject: (error: unknown) => fail(error)
	};
}

/**
 * A chat on the surface under test, reading and writing the shared storage.
 * Each call is a page load with its own composer, unless it is handed the
 * composer of an earlier one.
 */
function chatAt(
	threadId: string | null,
	composer = new ChatComposer({ surface, storeFiles: true })
) {
	const core = createChatSession(threadId);
	const ctx = new ChatUIContext(core, {} as ConvexClient, composer, { purpose: 'support' });
	return {
		ctx,
		composer,
		switchTo(next: string | null) {
			core.moveTo(next);
			ctx.activate();
		},
		/** Leave for `next` the way the support widget does, dropping what it leaves behind. */
		leaveFor(next: string | null) {
			const previous = core.conversation;
			core.setThread(next);
			ctx.activate();
			ctx.discardAttachments(previous);
			if (next === null) ctx.discardAttachments(core.conversation);
		}
	};
}

/** Send what `ctx` holds the way ChatInput does, and return the send's outcome callback. */
function sendFrom(ctx: InstanceType<typeof ChatUIContext>) {
	const snapshot = ctx.captureSendSnapshot();
	ctx.clearInputForSend(snapshot);
	const settle = ctx.beginSend(snapshot);
	ctx.clearAttachmentsForSend(snapshot);
	return settle;
}

const shot = () => new Blob(['x'], { type: 'image/png' });

/** Upload a screenshot and let it finish. */
async function uploadInto(ctx: InstanceType<typeof ChatUIContext>, filename: string, id: string) {
	const transfer = pendingTransfer();
	const upload = ctx.uploadScreenshot(shot(), filename);
	await vi.waitFor(() => expect(uploadFileWithProgress).toHaveBeenCalled());
	transfer.succeed(id);
	await upload;
}

function names(ctx: InstanceType<typeof ChatUIContext>) {
	return ctx.attachments.map((a) => ('name' in a ? a.name : undefined));
}

function statuses(ctx: InstanceType<typeof ChatUIContext>) {
	return ctx.attachments.map((a) => [
		'name' in a ? a.name : undefined,
		'uploadState' in a ? a.uploadState?.status : undefined
	]);
}

/** Start one screenshot that stays in transfer and one that fails. */
async function runningAndFailed(ctx: InstanceType<typeof ChatUIContext>) {
	const running = pendingTransfer();
	void ctx.uploadScreenshot(shot(), 'running.png');
	const failing = pendingTransfer();
	const failed = ctx.uploadScreenshot(shot(), 'failed.png');
	await vi.waitFor(() => expect(uploadFileWithProgress).toHaveBeenCalledTimes(2));
	failing.reject(new Error('storage unavailable'));
	await failed;
	return running;
}

function storedFile(key: string, name: string): Attachment {
	return {
		type: 'file',
		key,
		name,
		size: name.length,
		mimeType: 'text/plain',
		url: `https://example.test/${name}`,
		uploadState: { status: 'success', progress: 100, fileId: `file-${key}` }
	};
}

describe('ChatUIContext persisted attachments', () => {
	beforeAll(() => {
		vi.stubGlobal('localStorage', localStorageMock);
		// jsdom does not implement revokeObjectURL
		if (!('revokeObjectURL' in URL)) {
			Object.defineProperty(URL, 'revokeObjectURL', {
				value: () => {},
				writable: true,
				configurable: true
			});
		}
	});

	beforeEach(() => {
		uploadFileWithProgress.mockReset();
		storage.clear();
		surface = 'test-' + Math.random();
	});

	it('hands an uploaded attachment back to the next page load', async () => {
		const first = chatAt('thread-a');
		await uploadInto(first.ctx, 'shot.png', 'file-kept');

		const reloaded = chatAt('thread-a');
		expect(names(reloaded.ctx)).toEqual(['shot.png']);
		expect(reloaded.ctx.uploadedFileIds).toEqual(['file-kept']);
	});

	it('leaves a transfer that never finished behind', async () => {
		const first = chatAt('thread-a');
		pendingTransfer();
		void first.ctx.uploadScreenshot(shot(), 'shot.png');
		await vi.waitFor(() => expect(first.ctx.attachments).toHaveLength(1));

		// The bytes were in memory and the file never reached the server, so
		// there is nothing to point a restored tile at.
		expect(chatAt('thread-a').ctx.attachments).toHaveLength(0);
	});

	it('leaves a transfer that failed behind', async () => {
		const first = chatAt('thread-a');
		const transfer = pendingTransfer();
		const upload = first.ctx.uploadScreenshot(shot(), 'shot.png');
		await vi.waitFor(() => expect(uploadFileWithProgress).toHaveBeenCalled());
		transfer.reject(new Error('network'));
		await upload;

		expect(chatAt('thread-a').ctx.attachments).toHaveLength(0);
	});

	it('keeps what it was holding when the surface goes away', async () => {
		// Disposal empties both lists to release aborters and blob previews.
		// Saving that would erase exactly what the next load is meant to restore,
		// which would turn every unmount into the loss this exists to prevent.
		const first = chatAt('thread-a');
		await uploadInto(first.ctx, 'shot.png', 'file-kept');
		first.ctx.dispose();

		expect(names(chatAt('thread-a').ctx)).toEqual(['shot.png']);
	});

	it('forgets an attachment the user removed', async () => {
		const first = chatAt('thread-a');
		await uploadInto(first.ctx, 'shot.png', 'file-kept');
		first.ctx.removeAttachment(0);

		expect(chatAt('thread-a').ctx.attachments).toHaveLength(0);
	});

	it('forgets attachments once the message carrying them was sent', async () => {
		const first = chatAt('thread-a');
		await uploadInto(first.ctx, 'shot.png', 'file-sent');
		first.ctx.clearAttachments();

		expect(chatAt('thread-a').ctx.attachments).toHaveLength(0);
	});

	it('hands it back only to the thread it was picked in', async () => {
		const first = chatAt('thread-a');
		await uploadInto(first.ctx, 'from-a.png', 'file-a');

		const reloaded = chatAt('thread-b');
		expect(reloaded.ctx.attachments).toHaveLength(0);

		reloaded.switchTo('thread-a');
		expect(names(reloaded.ctx)).toEqual(['from-a.png']);
	});

	it('hands back a composer that had no thread yet', async () => {
		// Nothing has been sent, so the conversation has no id to file this under.
		const first = chatAt(null);
		await uploadInto(first.ctx, 'shot.png', 'file-new');

		expect(names(chatAt(null).ctx)).toEqual(['shot.png']);
	});

	it('does not lose a stored composer to an upload that lands before the chat renders', async () => {
		const first = chatAt('thread-a');
		await uploadInto(first.ctx, 'earlier.png', 'file-earlier');

		// Left out of the composer of the thread it is standing in, the stored file
		// would be written over by the very next save.
		const later = chatAt('thread-a');
		await uploadInto(later.ctx, 'later.png', 'file-later');

		expect(names(chatAt('thread-a').ctx).sort()).toEqual(['earlier.png', 'later.png']);
	});

	it('leaves a thread it only read to whichever page is standing in it', async () => {
		const seed = chatAt('thread-b');
		await uploadInto(seed.ctx, 'from-b.png', 'file-b');

		// Two tabs on the same chat. Both take thread-b off disk at startup; only
		// the second is in it. Writing the copy the first started with would undo
		// what the second does there.
		const otherTab = chatAt('thread-a');
		const inThreadB = chatAt('thread-b');
		await uploadInto(inThreadB.ctx, 'also-b.png', 'file-b2');
		await uploadInto(otherTab.ctx, 'from-a.png', 'file-a');

		expect(names(chatAt('thread-b').ctx).sort()).toEqual(['also-b.png', 'from-b.png']);
	});

	it('lets go of what is on screen when the session ends', async () => {
		// Emptying storage is not enough: this context holds its own copy and
		// would save it again. The support widget guarantees one is still mounted
		// after a sign-out, since it belongs to the shell rather than the route.
		const chat = chatAt('thread-a');
		await uploadInto(chat.ctx, 'shot.png', 'file-kept');
		chat.ctx.setInputValue('private draft');

		clearPersistedChatState();
		expect(chat.ctx.attachments).toHaveLength(0);
		expect(chat.ctx.inputValue).toBe('');

		// And its next save cannot bring it back for whoever signs in next.
		chat.ctx.addAttachments([]);
		expect(chatAt('thread-a').ctx.attachments).toHaveLength(0);
	});

	it('lets go when the session ends in another tab', async () => {
		// The register only knows the composers of its own page. A second tab
		// carries its own copy and would save it back over what was just emptied,
		// so it has to hear about it.
		const chat = chatAt('thread-a');
		await uploadInto(chat.ctx, 'shot.png', 'file-kept');

		window.dispatchEvent(
			new StorageEvent('storage', { key: 'chat:session-ended', newValue: '1-0.5' })
		);

		expect(chat.ctx.attachments).toHaveLength(0);
	});

	it('strikes every thread it was holding, not just the one on screen', async () => {
		const chat = chatAt('thread-a');
		await uploadInto(chat.ctx, 'from-a.png', 'file-a');
		chat.switchTo('thread-b');
		await uploadInto(chat.ctx, 'from-b.png', 'file-b');

		// Letting go has to reach what is set aside as well, rather than leaning
		// on the sweep to empty the whole key afterwards: another tab's session
		// end empties nothing here.
		window.dispatchEvent(
			new StorageEvent('storage', { key: 'chat:session-ended', newValue: '2-0.5' })
		);

		expect(chatAt('thread-a').ctx.attachments).toHaveLength(0);
	});

	it('leaves a thread it stepped out of to whichever page is in it now', async () => {
		const seed = chatAt('thread-b');
		await uploadInto(seed.ctx, 'from-b.png', 'file-b');

		// One tab was in thread-b and walked away, so it is holding a copy.
		const steppedOut = chatAt('thread-b');
		steppedOut.switchTo('thread-a');

		// Another tab is in thread-b now and adds to it.
		const stillThere = chatAt('thread-b');
		await uploadInto(stillThere.ctx, 'also-b.png', 'file-b2');

		// The first tab saves, in the thread it moved to. Its copy of thread-b is
		// older than what just happened there and may not go back.
		await uploadInto(steppedOut.ctx, 'from-a.png', 'file-a');

		expect(names(chatAt('thread-b').ctx).sort()).toEqual(['also-b.png', 'from-b.png']);
	});

	it('picks up what another tab added while it was away', async () => {
		// Walking back into a thread reads what is filed there now, the way the
		// draft beside it does. Taking the copy this page started with would
		// write it over whatever happened there since.
		const steppedOut = chatAt('thread-b');
		await uploadInto(steppedOut.ctx, 'from-b.png', 'file-b');
		steppedOut.switchTo('thread-a');

		const stillThere = chatAt('thread-b');
		await uploadInto(stillThere.ctx, 'also-b.png', 'file-b2');

		steppedOut.switchTo('thread-b');
		expect(names(steppedOut.ctx).sort()).toEqual(['also-b.png', 'from-b.png']);
		expect(names(chatAt('thread-b').ctx).sort()).toEqual(['also-b.png', 'from-b.png']);
	});

	it('frees the preview of the copy it replaces on the way in', async () => {
		// Entering hands the thread over to storage, and what comes back is the
		// same file without the local preview. The object being dropped is the
		// last reference to that preview, so it has to go here or the image
		// stays in memory for the life of the page.
		const revoked: string[] = [];
		vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => void revoked.push(url));

		const chat = chatAt('thread-a');
		await uploadInto(chat.ctx, 'shot.png', 'file-kept');
		const preview = chat.ctx.attachments[0];
		const previewUrl = preview && 'preview' in preview ? preview.preview : undefined;
		expect(previewUrl).toMatch(/^blob:/);

		chat.switchTo('thread-b');
		chat.switchTo('thread-a');

		expect(revoked).toContain(previewUrl);
	});

	it('lets go of what another tab took out while it was away', async () => {
		// The other direction of the same read: absence is an answer too, or a
		// page could put back what someone else deliberately removed.
		const steppedOut = chatAt('thread-b');
		await uploadInto(steppedOut.ctx, 'from-b.png', 'file-b');
		steppedOut.switchTo('thread-a');

		const stillThere = chatAt('thread-b');
		stillThere.ctx.removeAttachment(0);

		steppedOut.switchTo('thread-b');
		expect(steppedOut.ctx.attachments).toHaveLength(0);
		expect(chatAt('thread-b').ctx.attachments).toHaveLength(0);
	});

	it('keeps a failed transfer but not a stored file another tab took out while it was away', async () => {
		const steppedOut = chatAt('thread-b');
		await uploadInto(steppedOut.ctx, 'stored.png', 'file-b');
		const failing = pendingTransfer();
		const failed = steppedOut.ctx.uploadScreenshot(shot(), 'failed.png');
		await vi.waitFor(() => expect(uploadFileWithProgress).toHaveBeenCalledTimes(2));
		failing.reject(new Error('storage unavailable'));
		await failed;
		steppedOut.switchTo('thread-a');

		const stillThere = chatAt('thread-b');
		expect(names(stillThere.ctx)).toEqual(['stored.png']);
		stillThere.ctx.removeAttachment(0);

		steppedOut.switchTo('thread-b');
		expect(statuses(steppedOut.ctx)).toEqual([['failed.png', 'error']]);
	});

	it('does not bring back a stored file that expired while its thread was off screen', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			vi.setSystemTime(new Date('2026-08-01T08:00:00Z'));
			const chat = chatAt('thread-b');
			await uploadInto(chat.ctx, 'stored.png', 'file-b');
			chat.switchTo('thread-a');

			vi.setSystemTime(new Date('2026-08-01T21:00:00Z'));
			chat.switchTo('thread-b');

			expect(chat.ctx.attachments).toHaveLength(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it.each([
		{ opened: 'on the thread', closed: 'first' },
		{ opened: 'on the thread', closed: 'second' },
		{ opened: 'by switching to it', closed: 'first' },
		{ opened: 'by switching to it', closed: 'second' }
	] as const)(
		'shows a running and a failed transfer in a second view opened $opened, also after the $closed view closes',
		async ({ opened, closed }) => {
			const first = chatAt('thread-a');
			const running = await runningAndFailed(first.ctx);
			const second = chatAt(opened === 'on the thread' ? 'thread-a' : 'thread-b', first.composer);
			if (opened === 'by switching to it') second.switchTo('thread-a');

			const shown = [
				['running.png', 'uploading'],
				['failed.png', 'error']
			];
			expect(statuses(first.ctx)).toEqual(shown);
			expect(statuses(second.ctx)).toEqual(shown);

			const [gone, open] = closed === 'first' ? [first, second] : [second, first];
			gone.ctx.dispose();
			expect(statuses(open.ctx)).toEqual(shown);
			running.succeed('file-running');
			await vi.waitFor(() =>
				expect(statuses(open.ctx)).toEqual([
					['running.png', 'success'],
					['failed.png', 'error']
				])
			);
		}
	);

	it('leaves another conversation waiting for its id alone', async () => {
		// The empty key belongs to every conversation that has none yet. Being
		// given an id clears what this composer had there, and only that: another
		// tab may be waiting under the same key with files of its own.
		const mine = chatAt(null);
		const otherTab = chatAt(null);

		// The same bytes under the same name, which is one file as far as storage
		// is concerned: it deduplicates by content and hands both the same id.
		// Only the transfer that stored each one tells them apart.
		await uploadInto(mine.ctx, 'shared.png', 'file-deduplicated');
		await uploadInto(otherTab.ctx, 'shared.png', 'file-deduplicated');

		mine.switchTo('thread-a');
		expect(names(mine.ctx)).toEqual(['shared.png']);
		mine.ctx.clearAttachments();

		expect(chatAt(null).ctx.attachments).toHaveLength(1);
	});

	it.each([
		{ target: 'an existing thread', next: 'thread-a', opened: 'before' },
		{ target: 'an existing thread', next: 'thread-a', opened: 'after' },
		{ target: 'a new conversation', next: null, opened: 'before' },
		{ target: 'a new conversation', next: null, opened: 'after' }
	] as const)(
		'keeps what another tab stored without an id when it leaves for $target, opened $opened that tab stored it',
		async ({ next, opened }) => {
			const store = () => new ChatAttachmentStore(surface).readThread(null);
			const mine = opened === 'before' ? chatAt(null) : undefined;
			const otherTab = chatAt(null);
			await uploadInto(otherTab.ctx, 'theirs.png', 'file-theirs');
			const leaving = mine ?? chatAt(null);
			if (opened === 'after') {
				expect(names(leaving.ctx)).toEqual(['theirs.png']);
				await uploadInto(leaving.ctx, 'mine.png', 'file-mine');
				expect(store().map((a) => ('name' in a ? a.name : undefined))).toEqual([
					'theirs.png',
					'mine.png'
				]);
			}

			leaving.leaveFor(next);

			expect(store().map((a) => ('name' in a ? a.name : undefined))).toEqual(['theirs.png']);
		}
	);

	it('moves the composer with the conversation when it gets its id', async () => {
		const chat = chatAt(null);
		await uploadInto(chat.ctx, 'shot.png', 'file-new');

		chat.switchTo('thread-a');
		expect(names(chat.ctx)).toEqual(['shot.png']);
		// Sent, so this thread's composer is empty. Nothing may be left under the
		// id it had before, or the next conversation would open holding it.
		chat.ctx.clearAttachments();

		expect(chatAt(null).ctx.attachments).toHaveLength(0);
	});

	it('does not double up when the same file is restored and picked again', async () => {
		const first = chatAt('thread-a');
		await uploadInto(first.ctx, 'shot.png', 'file-kept');

		// Same thread, and the restored copy is already sitting in the composer.
		const reloaded = chatAt('thread-a');
		reloaded.switchTo('thread-b');
		reloaded.switchTo('thread-a');
		expect(names(reloaded.ctx)).toEqual(['shot.png']);
	});

	it('puts a refused file back beside a later upload in the matching surface and thread only', () => {
		const matching = chatAt('thread-a');
		const otherThread = chatAt('thread-b', matching.composer);
		matching.ctx.addAttachments([storedFile('restored', 'restored.txt')]);
		const settle = sendFrom(matching.ctx);
		const later: Attachment = {
			type: 'file',
			key: 'later',
			name: 'later.txt',
			size: 5,
			mimeType: 'text/plain',
			uploadState: { status: 'uploading', progress: 50 }
		};
		matching.ctx.addAttachments([later]);
		surface = 'other-' + Math.random();
		const otherSurface = chatAt('thread-a');

		settle('refused');

		expect(names(matching.ctx)).toEqual(['restored.txt', 'later.txt']);
		expect(matching.ctx.attachments[1]).toEqual(later);
		expect(otherThread.ctx.attachments).toHaveLength(0);
		expect(otherSurface.ctx.attachments).toHaveLength(0);
	});

	it('keeps a refused file when a later upload of its thread finishes off screen', async () => {
		const page = chatAt('thread-1');
		const stopKeeping = page.composer.keepFiles();
		page.ctx.activate();
		await uploadInto(page.ctx, 'sent.png', 'file-sent');
		const settle = sendFrom(page.ctx);
		uploadFileWithProgress.mockClear();
		const later = pendingTransfer();
		const upload = page.ctx.uploadScreenshot(shot(), 'later.png');
		await vi.waitFor(() => expect(uploadFileWithProgress).toHaveBeenCalled());

		page.switchTo('thread-2');
		settle('refused');
		later.succeed('file-later');
		await upload;
		page.switchTo('thread-1');

		expect(names(page.ctx)).toEqual(['sent.png', 'later.png']);
		stopKeeping();
	});

	it('puts a refused file back into a replacement view when storage fails, and permits removal', () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const first = chatAt('thread-a');
		first.ctx.addAttachments([storedFile('restored', 'restored.txt')]);
		const settle = sendFrom(first.ctx);
		first.ctx.dispose();
		const replacement = chatAt('thread-a', first.composer);
		const setItem = vi.spyOn(localStorageMock, 'setItem').mockImplementation(() => {
			throw new DOMException('QuotaExceededError');
		});

		settle('refused');

		expect(names(replacement.ctx)).toEqual(['restored.txt']);
		setItem.mockRestore();
		replacement.ctx.removeAttachment(0);
		expect(replacement.ctx.attachments).toHaveLength(0);
		expect(new ChatAttachmentStore(surface).readThread('thread-a')).toHaveLength(0);
	});
});
