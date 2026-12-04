// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest } from 'convex-test';
import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components } from '../../convex/_generated/api';
import schema from '../../convex/schema';
import authSchema from '../../convex-components/betterAuth/schema';
import type { Id } from '../../convex/_generated/dataModel';
import { MAX_MESSAGE_FILES, MAX_MESSAGE_LENGTH } from '../constants';
import { preloadComponent } from '../convexComponents.fixtures';
import { convexModules, preloadModules } from '../convexTest.modules';
import { signInAs } from '../sessions.fixtures';
import { FILE_ERROR_CODES } from '../files/errors';
import { SUPPORT_ERROR_CODES } from './errors';

const betterAuthModules = await preloadModules(
	import.meta.glob('../../convex-components/betterAuth/**/*.ts')
);
const agentComponent = await preloadComponent.agent();
const rateLimiterComponent = await preloadComponent.rateLimiter();

const ANONYMOUS_MESSAGES_PER_MINUTE = 3;

const harness = () => {
	const t = convexTest(schema, convexModules);
	t.registerComponent('betterAuth', authSchema, betterAuthModules);
	agentComponent.register(t);
	rateLimiterComponent.register(t);
	return t;
};
type Harness = ReturnType<typeof harness>;
type Caller = Pick<Harness, 'query' | 'mutation'>;

async function refusal(call: Promise<unknown>) {
	const error = await call.then(
		() => undefined,
		(reason: unknown) => reason
	);
	if (!(error instanceof ConvexError)) throw new Error(`Expected a ConvexError, got ${error}`);
	return error.data;
}

const agentMessages = async (t: Harness, threadId: string) =>
	(
		await t.query(components.agent.messages.listMessagesByThreadId, {
			threadId,
			order: 'asc',
			paginationOpts: { numItems: 10, cursor: null }
		})
	).page;

const visitorMessages = async (t: Harness, threadId: string) =>
	(await agentMessages(t, threadId)).filter(({ message }) => message?.role === 'user');

const fileParts = async (t: Harness, threadId: string) =>
	(await visitorMessages(t, threadId))
		.flatMap(({ message }) =>
			Array.isArray(message?.content) ? message.content.map((part) => part.type) : []
		)
		.filter((type) => type === 'file').length;

async function storeFile(t: Harness, ownerId?: string, hash = 'notes') {
	const storageId = await t.run((ctx) =>
		ctx.storage.store(new Blob([hash], { type: 'text/plain' }))
	);
	const { fileId } = await t.mutation(components.agent.files.addFile, {
		storageId,
		hash,
		filename: `${hash}.txt`,
		mediaType: 'text/plain'
	});
	if (ownerId !== undefined) {
		await t.run((ctx) => ctx.db.insert('fileOwners', { fileId, ownerId }));
	}
	return fileId;
}

async function removeStorageBlob(t: Harness, fileId: string) {
	const file = await t.query(components.agent.files.get, { fileId });
	if (!file) throw new Error(`No component file ${fileId}`);
	await t.run((ctx) => ctx.storage.delete(file.storageId as Id<'_storage'>));
}

const sideEffects = (t: Harness) =>
	t.run(async (ctx) => ({
		threads: await ctx.db.query('supportThreads').take(20),
		contexts: await ctx.db.query('supportMessageContexts').take(20),
		jobs: await ctx.db.system.query('_scheduled_functions').take(20)
	}));

async function ownedThread(t: Harness) {
	const owner = await signInAs(t, 'visitor');
	const { threadId } = await owner.caller.mutation(api.support.threads.getOrCreateWarmThread, {});
	return { threadId, owner };
}

const firstPage = { numItems: 10, cursor: null };

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('support message access', () => {
	it('refuses a thread in the order unknown, unauthenticated, foreign', async () => {
		const t = harness();
		const { threadId } = await ownedThread(t);
		const stranger = await signInAs(t, 'visitor');
		const calls = (caller: Caller, args: { threadId: string }) => [
			caller.query(api.support.messages.listMessages, { ...args, paginationOpts: firstPage }),
			caller.mutation(api.support.messages.sendMessage, { ...args, prompt: 'Hello' })
		];

		const cases: Array<[Caller, { threadId: string }, string]> = [
			[t, { threadId: 'thread_missing' }, SUPPORT_ERROR_CODES.threadNotFound],
			[t, { threadId }, SUPPORT_ERROR_CODES.authenticationRequired],
			[stranger.caller, { threadId }, SUPPORT_ERROR_CODES.threadForbidden]
		];
		for (const [caller, args, code] of cases) {
			for (const call of calls(caller, args)) expect(await refusal(call)).toEqual({ code });
		}
		expect(await agentMessages(t, threadId)).toEqual([]);
	});

	it('lists and accepts messages for the owner', async () => {
		const t = harness();
		const { threadId, owner } = await ownedThread(t);

		const { messageId } = await owner.caller.mutation(api.support.messages.sendMessage, {
			threadId,
			prompt: 'Hello'
		});
		const listed = await owner.caller.query(api.support.messages.listMessages, {
			threadId,
			paginationOpts: firstPage
		});

		expect(
			listed.page.filter(({ role }) => role === 'user').map(({ id, text }) => ({ id, text }))
		).toEqual([{ id: messageId, text: 'Hello' }]);
	});

	it('refuses an overlong message with its limit before checking access', async () => {
		const t = harness();
		const { threadId, owner } = await ownedThread(t);

		const cases: Array<[Caller, { threadId: string }]> = [
			[t, { threadId: 'thread_missing' }],
			[t, { threadId }],
			[owner.caller, { threadId }]
		];
		for (const [caller, args] of cases) {
			const call = caller.mutation(api.support.messages.sendMessage, {
				...args,
				prompt: 'x'.repeat(MAX_MESSAGE_LENGTH + 1)
			});
			expect(await refusal(call)).toEqual({
				code: SUPPORT_ERROR_CODES.messageTooLong,
				maxLength: MAX_MESSAGE_LENGTH
			});
		}
		expect(await agentMessages(t, threadId)).toEqual([]);
	});

	it('refuses more file ids than the cap before checking access or the rate limit', async () => {
		const t = harness();
		const { threadId, owner } = await ownedThread(t);
		const stranger = await signInAs(t, 'visitor');
		const fileId = await storeFile(t);
		for (let sent = 0; sent < ANONYMOUS_MESSAGES_PER_MINUTE; sent++) {
			await owner.caller.mutation(api.support.messages.sendMessage, {
				threadId,
				prompt: 'Hello'
			});
		}

		const cases: Array<[Caller, { threadId: string }]> = [
			[t, { threadId: 'thread_missing' }],
			[t, { threadId }],
			[stranger.caller, { threadId }],
			[owner.caller, { threadId }]
		];
		for (const [caller, args] of cases) {
			const call = caller.mutation(api.support.messages.sendMessage, {
				...args,
				prompt: 'Files',
				fileIds: Array(MAX_MESSAGE_FILES + 1).fill(fileId)
			});
			expect(await refusal(call)).toEqual({
				code: SUPPORT_ERROR_CODES.tooManyFiles,
				maxFiles: MAX_MESSAGE_FILES
			});
		}
		expect(await visitorMessages(t, threadId)).toHaveLength(ANONYMOUS_MESSAGES_PER_MINUTE);
		expect(await fileParts(t, threadId)).toBe(0);
	});

	it('accepts a send with exactly the cap of file ids', async () => {
		const t = harness();
		const { threadId, owner } = await ownedThread(t);
		const fileId = await storeFile(t, owner.userId);

		await expect(
			owner.caller.mutation(api.support.messages.sendMessage, {
				threadId,
				prompt: 'Files',
				fileIds: Array(MAX_MESSAGE_FILES).fill(fileId)
			})
		).resolves.toMatchObject({ messageId: expect.any(String) });
		expect(await visitorMessages(t, threadId)).toHaveLength(1);
		expect(await fileParts(t, threadId)).toBe(MAX_MESSAGE_FILES);
	});

	it('refuses a file another visitor uploaded or nobody uploaded, without writes', async () => {
		const t = harness();
		const { threadId, owner } = await ownedThread(t);
		const stranger = await signInAs(t, 'visitor');
		const own = await storeFile(t, owner.userId, 'own');
		const foreign = await storeFile(t, stranger.userId, 'foreign');
		const ownerless = await storeFile(t, undefined, 'ownerless');
		const before = await sideEffects(t);

		for (const fileIds of [[foreign], [ownerless], [own, foreign]]) {
			const call = owner.caller.mutation(api.support.messages.sendMessage, {
				threadId,
				prompt: 'Files',
				fileIds
			});
			expect(await refusal(call)).toEqual({ code: SUPPORT_ERROR_CODES.attachmentUnavailable });
		}
		expect(await visitorMessages(t, threadId)).toEqual([]);
		expect(await sideEffects(t)).toEqual(before);
	});

	it.each([
		[
			'component row',
			(t: Harness, fileId: string) =>
				t.mutation(components.agent.files.deleteFiles, { fileIds: [fileId], force: true })
		],
		['storage blob', removeStorageBlob]
	])('refuses an own file whose %s is gone, without writes', async (_gone, remove) => {
		const t = harness();
		const { threadId, owner } = await ownedThread(t);
		const fileId = await storeFile(t, owner.userId);
		await remove(t, fileId);
		const before = await sideEffects(t);

		const call = owner.caller.mutation(api.support.messages.sendMessage, {
			threadId,
			prompt: 'Files',
			fileIds: [fileId]
		});

		expect(await refusal(call)).toEqual({ code: SUPPORT_ERROR_CODES.attachmentUnavailable });
		expect(await visitorMessages(t, threadId)).toEqual([]);
		expect(await sideEffects(t)).toEqual(before);
	});

	it('lets a resolver fault other than a missing file fail the send', async () => {
		const t = harness();
		const { threadId, owner } = await ownedThread(t);
		await t.run((ctx) =>
			ctx.db.insert('fileOwners', { fileId: 'not_a_file_id', ownerId: owner.userId })
		);

		const error = await owner.caller
			.mutation(api.support.messages.sendMessage, {
				threadId,
				prompt: 'Files',
				fileIds: ['not_a_file_id']
			})
			.then(
				() => undefined,
				(reason: unknown) => reason
			);

		expect(error).toBeInstanceOf(Error);
		expect(error).not.toBeInstanceOf(ConvexError);
		expect(await visitorMessages(t, threadId)).toEqual([]);
	});

	it('refuses an anonymous owner past the per-minute limit with a retry time', async () => {
		const t = harness();
		const { threadId, owner } = await ownedThread(t);
		const send = () =>
			owner.caller.mutation(api.support.messages.sendMessage, {
				threadId,
				prompt: 'Hello'
			});

		for (let sent = 0; sent < ANONYMOUS_MESSAGES_PER_MINUTE; sent++) await send();
		const data = await refusal(send());

		expect(data).toEqual({ code: 'RATE_LIMITED', retryAfter: expect.any(Number) });
		expect(data.retryAfter).toBeGreaterThan(0);
		expect(await visitorMessages(t, threadId)).toHaveLength(ANONYMOUS_MESSAGES_PER_MINUTE);
	});

	it('returns image dimensions without a session', async () => {
		const t = harness();
		const url = 'https://files.test/a.png';
		await t.run((ctx) =>
			ctx.db.insert('fileMetadata', {
				fileId: 'f1',
				storageId: 's1',
				url,
				width: 4,
				height: 3,
				createdAt: 0
			})
		);

		expect(
			await t.query(api.support.messages.getFileMetadataBatch, {
				urls: [url, 'https://files.test/missing.png']
			})
		).toEqual({ [url]: { width: 4, height: 3 } });
		expect(
			await refusal(
				t.query(api.support.messages.getFileMetadataBatch, {
					urls: Array.from({ length: 101 }, (_, index) => `https://files.test/${index}.png`)
				})
			)
		).toEqual({ code: FILE_ERROR_CODES.metadataLimit, maxUrls: 100 });
	});
});
