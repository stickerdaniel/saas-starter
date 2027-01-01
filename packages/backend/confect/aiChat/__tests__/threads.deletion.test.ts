// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, components, internal } from '../../../convex/_generated/api';
import schema from '../../../convex/schema';
import { preloadComponent } from '../../convexComponents.fixtures';
import { convexModules } from '../../convexTest.modules';
import { signInAs } from '../../sessions.fixtures';

const HOUR = 60 * 60 * 1000;
const agentComponent = await preloadComponent.agent();
const rateLimiterComponent = await preloadComponent.rateLimiter();
const betterAuthComponent = await preloadComponent.betterAuth();

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

async function openAccount() {
	const t = convexTest(schema, convexModules);
	agentComponent.register(t);
	rateLimiterComponent.register(t);
	betterAuthComponent.register(t);
	const { caller, userId } = await signInAs(t, 'account');

	const runJobs = () => t.finishAllScheduledFunctions(vi.runAllTimers);
	return {
		runJobs,
		openChat: async () => (await caller.mutation(api.aiChat.threads.createThread, {})).threadId,
		deleteChat: (threadId: string) =>
			caller.mutation(api.aiChat.threads.deleteThread, { threadId }),
		async write(threadId: string, count: number, fileIds?: string[]) {
			await t.mutation(components.agent.messages.addMessages, {
				threadId,
				messages: Array.from({ length: count }, (_, index) => ({
					message: { role: 'user' as const, content: `Private note ${index}` },
					fileIds
				}))
			});
		},
		async stream(threadId: string) {
			const streamId = await t.mutation(components.agent.streams.create, {
				threadId,
				order: 0,
				stepOrder: 1
			});
			await t.mutation(components.agent.streams.addDelta, {
				streamId,
				start: 0,
				end: 1,
				parts: [{ type: 'text-delta', id: 'reply', delta: 'Private answer' }]
			});
			await t.mutation(components.agent.streams.finish, { streamId });
			return streamId;
		},
		async upload() {
			const storageId = await t.run((ctx) => ctx.storage.store(new Blob([crypto.randomUUID()])));
			const { fileId } = await t.mutation(components.agent.files.addFile, {
				storageId,
				hash: crypto.randomUUID(),
				mediaType: 'text/plain'
			});
			await t.run((ctx) => ctx.db.insert('fileOwners', { fileId, ownerId: userId }));
			return { storageId, fileId };
		},
		async messages(threadId: string) {
			const { page } = await t.query(components.agent.messages.listMessagesByThreadId, {
				threadId,
				order: 'asc',
				paginationOpts: { cursor: null, numItems: 1000 }
			});
			return page.length;
		},
		found: (threadId: string, text: string) =>
			t.query(components.agent.messages.textSearch, { threadId, text, limit: 10 }),
		thread: (threadId: string) => t.query(components.agent.threads.getThread, { threadId }),
		streams: (threadId: string) =>
			t.query(components.agent.streams.list, {
				threadId,
				statuses: ['streaming', 'finished', 'aborted']
			}),
		async vacuumAfter(hours: number) {
			vi.setSystemTime(Date.now() + hours * HOUR);
			await t.mutation(internal.files.vacuum.deleteUnusedFiles, {});
			await runJobs();
		},
		blob: (storageId: Awaited<ReturnType<typeof store>>) =>
			t.run(async (ctx) => (await ctx.storage.get(storageId)) !== null),
		fileOwners: () =>
			t.run(async (ctx) => (await ctx.db.query('fileOwners').take(10)).map((row) => row.fileId))
	};

	function store() {
		return t.run((ctx) => ctx.storage.store(new Blob()));
	}
}

it('removes every message and stream of a long chat and nothing of another chat', async () => {
	const account = await openAccount();
	const long = await account.openChat();
	const other = await account.openChat();
	for (let page = 0; page < 5; page++) await account.write(long, 90);
	await account.stream(long);
	await account.write(other, 3);
	await account.stream(other);
	expect(await account.messages(long)).toBe(450);
	expect(await account.found(long, 'Private')).not.toEqual([]);

	await account.deleteChat(long);
	await account.runJobs();

	expect(await account.messages(long)).toBe(0);
	expect(await account.found(long, 'Private')).toEqual([]);
	expect(await account.streams(long)).toEqual([]);
	expect(await account.thread(long)).toBeNull();
	expect(await account.messages(other)).toBe(3);
	expect(await account.thread(other)).not.toBeNull();
});

it('removes the files only the deleted chat used', async () => {
	const account = await openAccount();
	const deleted = await account.openChat();
	const kept = await account.openChat();
	const own = await account.upload();
	const shared = await account.upload();
	await account.write(deleted, 1, [own.fileId, shared.fileId]);
	await account.write(kept, 1, [shared.fileId]);

	await account.deleteChat(deleted);
	await account.runJobs();
	await account.vacuumAfter(25);

	expect(await account.blob(own.storageId)).toBe(false);
	expect(await account.blob(shared.storageId)).toBe(true);
	expect(await account.fileOwners()).toEqual([shared.fileId]);
});
