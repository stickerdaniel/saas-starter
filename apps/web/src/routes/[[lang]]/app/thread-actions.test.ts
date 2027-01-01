import { describe, expect, it, vi } from 'vitest';
import type { OptimisticLocalStore } from 'convex/browser';
import { getFunctionName, type FunctionReference } from 'convex/server';
import { threadActions, type ThreadActionsOptions } from './thread-actions.ts';

type Thread = { _id: string; title: string };
type List = { args: { limit: number }; value: { threads: Thread[]; hasMore: boolean } | undefined };
type MutationOptions = { optimisticUpdate: (store: OptimisticLocalStore) => void };

const threads = (...titles: string[]): Thread[] =>
	titles.map((title) => ({ _id: `thread-${title}`, title }));

function sidebar({ open }: { open?: string } = {}) {
	const lists: List[] = [
		{ args: { limit: 10 }, value: { threads: threads('a', 'b'), hasMore: true } },
		{ args: { limit: 15 }, value: undefined },
		{ args: { limit: 20 }, value: { threads: threads('a', 'b', 'c'), hasMore: false } }
	];
	const store = {
		getAllQueries: () => lists,
		setQuery: (_query: unknown, args: List['args'], value: List['value']) => {
			lists.find((list) => list.args.limit === args.limit)!.value = value;
		}
	} as unknown as OptimisticLocalStore;
	const steps: string[] = [];
	const answer = Promise.withResolvers<null>();
	const mutation = vi.fn(
		(query: FunctionReference<'mutation'>, args: object, options: MutationOptions) => {
			steps.push(`${getFunctionName(query)} ${JSON.stringify(args)}`);
			options.optimisticUpdate(store);
			return answer.promise;
		}
	);
	const actions = threadActions({
		client: { mutation } as unknown as ThreadActionsOptions['client'],
		isOpen: (threadId) => threadId === open,
		openNewChat: async () => void steps.push('new chat'),
		discardUnsent: (threadId) => void steps.push(`discard ${threadId}`)
	});
	const shown = () => lists.map(({ value }) => value?.threads.map((thread) => thread.title));
	return { actions, answer, steps, shown };
}

describe('renaming a chat', () => {
	it('shows the new title in every loaded list before the server answers', () => {
		const { actions, steps, shown } = sidebar();

		void actions.rename('thread-b', 'Plans');

		expect(steps).toEqual(['aiChat/threads:renameThread {"threadId":"thread-b","title":"Plans"}']);
		expect(shown()).toEqual([['a', 'Plans'], undefined, ['a', 'Plans', 'c']]);
	});
});

describe('deleting a chat', () => {
	it('takes it out of every loaded list before the server answers', async () => {
		const { actions, steps, shown } = sidebar();

		void actions.remove('thread-b');

		await vi.waitFor(() => expect(shown()).toEqual([['a'], undefined, ['a', 'c']]));
		expect(steps).toEqual(['aiChat/threads:deleteThread {"threadId":"thread-b"}']);
	});

	it('leaves the open chat first and drops its unsent work last', async () => {
		const { actions, answer, steps } = sidebar({ open: 'thread-b' });
		answer.resolve(null);

		await actions.remove('thread-b');

		expect(steps).toEqual([
			'new chat',
			'aiChat/threads:deleteThread {"threadId":"thread-b"}',
			'discard thread-b'
		]);
	});

	it('keeps the unsent work of a chat the server did not delete', async () => {
		const { actions, answer, steps } = sidebar();
		answer.reject(new Error('offline'));

		await expect(actions.remove('thread-b')).rejects.toThrow('offline');

		expect(steps).not.toContain('discard thread-b');
	});
});
