import { api } from '@repo/backend/convex/_generated/api.js';
import type { ConvexClient, OptimisticLocalStore } from 'convex/browser';
import type { FunctionReturnType } from 'convex/server';

type Threads = FunctionReturnType<typeof api.aiChat.threads.listThreads>['threads'];

const { listThreads, renameThread, deleteThread } = api.aiChat.threads;

const changeLists = (change: (threads: Threads) => Threads) => (store: OptimisticLocalStore) => {
	for (const { args, value } of store.getAllQueries(listThreads)) {
		if (value) store.setQuery(listThreads, args, { ...value, threads: change(value.threads) });
	}
};

export type ThreadActionsOptions = {
	client: Pick<ConvexClient, 'mutation'>;
	isOpen: (threadId: string) => boolean;
	openNewChat: () => Promise<unknown>;
	discardUnsent: (threadId: string) => void;
};

/** What the sidebar does to a chat; every loaded list shows it before the server answers. */
export const threadActions = ({
	client,
	isOpen,
	openNewChat,
	discardUnsent
}: ThreadActionsOptions) => ({
	rename: (threadId: string, title: string) =>
		client.mutation(
			renameThread,
			{ threadId, title },
			{
				optimisticUpdate: changeLists((threads) =>
					threads.map((thread) => (thread._id === threadId ? { ...thread, title } : thread))
				)
			}
		),

	async remove(threadId: string) {
		// The open chat's page reads the thread, so it leaves before the thread does.
		if (isOpen(threadId)) await openNewChat();
		await client.mutation(
			deleteThread,
			{ threadId },
			{
				optimisticUpdate: changeLists((threads) =>
					threads.filter((thread) => thread._id !== threadId)
				)
			}
		);
		discardUnsent(threadId);
	}
});
