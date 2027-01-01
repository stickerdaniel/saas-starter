import { getFunctionName, type FunctionReference } from 'convex/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../authComponent', () => ({
	authComponent: {
		safeGetAuthUser: vi.fn(),
		getAnyUserById: vi.fn()
	}
}));

vi.mock('../agent', () => ({
	supportAgent: {
		updateThreadMetadata: vi.fn(),
		deleteThreadAsync: vi.fn()
	}
}));

vi.mock('../../../convex/_generated/api', () => ({
	components: {
		agent: {
			threads: {
				getThread: 'components.agent.threads.getThread'
			},
			messages: {
				listMessagesByThreadId: 'components.agent.messages.listMessagesByThreadId'
			}
		},
		betterAuth: {
			adapter: {
				findOne: 'components.betterAuth.adapter.findOne'
			}
		}
	},
	internal: {
		support: {
			threads: { syncUserProfile: 'internal.support.threads.syncUserProfile' }
		}
	}
}));

import { authComponent } from '../../authComponent';
import { backfillThreadMetadata, syncUserProfile } from '../../../convex/support/threads';

const getAnyUserByIdMock = authComponent.getAnyUserById as unknown as ReturnType<typeof vi.fn>;

type MutationHandler<TArgs, TResult> = {
	_handler: (ctx: unknown, args: TArgs) => Promise<TResult>;
};

const backfillThreadMetadataHandler = backfillThreadMetadata as unknown as MutationHandler<
	Record<string, never>,
	{ updated: number; total: number }
>;
const syncUserProfileHandler = syncUserProfile as unknown as MutationHandler<
	{
		userId: string;
		userName?: string;
		userEmail?: string;
		previousEmail?: string;
		cursor?: string;
		endCursor?: string;
	},
	null
>;

/**
 * Serves `threads` in index order the way `.paginate()` does, one page per call.
 * A range longer than `splitAbove` comes back incomplete with `SplitRequired`,
 * as a page that hit `maximumBytesRead` does.
 */
function paginateOver<T>(threads: T[], splitAbove = Infinity) {
	return vi.fn(
		async ({
			numItems,
			cursor,
			endCursor
		}: {
			numItems: number;
			cursor: string | null;
			endCursor?: string | null;
		}) => {
			const start = cursor === null ? 0 : Number(cursor);
			const end =
				endCursor == null ? Math.min(start + numItems, threads.length) : Number(endCursor);
			if (end - start > splitAbove) {
				return {
					page: threads.slice(start, start + splitAbove),
					isDone: false,
					continueCursor: String(end),
					pageStatus: 'SplitRequired' as const,
					splitCursor: String(start + Math.floor((end - start) / 2))
				};
			}
			return {
				page: threads.slice(start, end),
				isDone: end >= threads.length,
				continueCursor: String(end)
			};
		}
	);
}

function threadRows(count: number) {
	return Array.from({ length: count }, (_, i) => ({ _id: `doc_${i}`, threadId: `thread_${i}` }));
}

/** Runs every scheduled continuation, including ones scheduled by a continuation. */
async function drainScheduled(
	runAfter: ReturnType<typeof vi.fn>,
	ctx: unknown,
	handlers: Record<string, MutationHandler<never, unknown>>
) {
	for (let i = 0; i < runAfter.mock.calls.length; i++) {
		const [, ref, args] = runAfter.mock.calls[i] as [number, FunctionReference<'mutation'>, never];
		await handlers[getFunctionName(ref)]._handler(ctx, args);
	}
}

describe('support maintenance helpers', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('backfills support denormalized fields from the live user profile', async () => {
		const collect = vi.fn().mockResolvedValue([
			{
				_id: 'support_doc_1',
				threadId: 'thread_1',
				userId: 'user_1',
				userName: 'Ada Old',
				userEmail: 'old@example.com'
			},
			{
				_id: 'support_doc_anon',
				threadId: 'thread_anon',
				userId: 'anon_123'
			}
		]);
		const patch = vi.fn().mockResolvedValue(undefined);
		const runQuery = vi.fn(async (ref: string, args: { threadId?: string }) => {
			if (ref === 'components.agent.threads.getThread') {
				return { _id: args.threadId, title: 'Billing', summary: 'Upgrade issue' };
			}
			if (ref === 'components.betterAuth.adapter.findOne') {
				return { name: 'Ada', email: 'ada@example.com' };
			}
			if (ref === 'components.agent.messages.listMessagesByThreadId') {
				return {
					page: [
						{
							text: 'Latest support reply',
							_creationTime: 1234,
							agentName: 'Kai',
							message: { role: 'assistant' }
						}
					]
				};
			}
			throw new Error(`Unexpected runQuery ref: ${ref}`);
		});
		const ctx = {
			db: {
				query: vi.fn(() => ({
					collect
				})),
				patch
			},
			runQuery
		};

		const result = await backfillThreadMetadataHandler._handler(ctx, {});

		expect(result).toEqual({ updated: 2, total: 2 });

		// Authenticated thread: stale denormalized values are replaced by the live profile
		expect(patch).toHaveBeenNthCalledWith(1, 'supportThreads', 'support_doc_1', {
			title: 'Billing',
			summary: 'Upgrade issue',
			userName: 'Ada',
			userEmail: 'ada@example.com',
			lastMessage: 'Latest support reply',
			lastMessageAt: 1234,
			lastMessageRole: 'assistant',
			lastAgentName: 'Kai',
			searchText: 'billing | upgrade issue | latest support reply | ada | ada@example.com'
		});

		// Anonymous thread: no profile fetch, no identity in searchText
		expect(patch).toHaveBeenNthCalledWith(2, 'supportThreads', 'support_doc_anon', {
			title: 'Billing',
			summary: 'Upgrade issue',
			userName: undefined,
			userEmail: undefined,
			lastMessage: 'Latest support reply',
			lastMessageAt: 1234,
			lastMessageRole: 'assistant',
			lastAgentName: 'Kai',
			searchText: 'billing | upgrade issue | latest support reply'
		});

		const profileLookups = runQuery.mock.calls.filter(
			([ref]) => ref === 'components.betterAuth.adapter.findOne'
		);
		expect(profileLookups).toHaveLength(1);
		expect(profileLookups[0][1]).toEqual({
			model: 'user',
			where: [{ field: '_id', operator: 'eq', value: 'user_1' }],
			select: ['name', 'email', 'isAnonymous']
		});
	});

	it('syncs denormalized profile fields across all threads of a user', async () => {
		const paginate = paginateOver([
			{
				_id: 'support_doc_1',
				title: 'Billing',
				summary: 'Upgrade issue',
				lastMessage: 'Latest support reply',
				userName: 'Ada Old',
				userEmail: 'old@example.com',
				notificationEmail: 'custom@example.com',
				updatedAt: 1000
			},
			{
				_id: 'support_doc_2',
				userName: 'Ada Old',
				userEmail: 'old@example.com',
				notificationEmail: 'old@example.com'
			},
			{ _id: 'support_doc_3' },
			{
				_id: 'support_doc_4',
				userName: 'Ada Old',
				userEmail: 'typed@example.com',
				notificationEmail: 'typed@example.com'
			}
		]);
		const withIndex = vi.fn(() => ({ paginate }));
		const patch = vi.fn().mockResolvedValue(undefined);
		const runAfter = vi.fn().mockResolvedValue(undefined);
		const ctx = {
			db: {
				query: vi.fn(() => ({ withIndex })),
				patch
			},
			scheduler: { runAfter }
		};

		const result = await syncUserProfileHandler._handler(ctx, {
			userId: 'user_1',
			userName: 'Ada New',
			userEmail: 'new@example.com',
			previousEmail: 'old@example.com'
		});

		expect(result).toBeNull();
		// Exact patch objects: a typed notificationEmail and updatedAt stay untouched
		expect(patch).toHaveBeenNthCalledWith(1, 'supportThreads', 'support_doc_1', {
			userName: 'Ada New',
			userEmail: 'new@example.com',
			notificationEmail: 'custom@example.com',
			searchText:
				'billing | upgrade issue | latest support reply | ada new | new@example.com | custom@example.com'
		});
		expect(patch).toHaveBeenNthCalledWith(2, 'supportThreads', 'support_doc_2', {
			userName: 'Ada New',
			userEmail: 'new@example.com',
			notificationEmail: 'new@example.com',
			searchText: 'ada new | new@example.com'
		});
		expect(patch).toHaveBeenNthCalledWith(3, 'supportThreads', 'support_doc_3', {
			userName: 'Ada New',
			userEmail: 'new@example.com',
			notificationEmail: undefined,
			searchText: 'ada new | new@example.com'
		});
		expect(patch).toHaveBeenNthCalledWith(4, 'supportThreads', 'support_doc_4', {
			userName: 'Ada New',
			userEmail: 'new@example.com',
			notificationEmail: 'typed@example.com',
			searchText: 'ada new | new@example.com | typed@example.com'
		});
		expect(runAfter).not.toHaveBeenCalled();
	});

	it('syncs the profile past the first page through scheduled continuations', async () => {
		const threads = threadRows(250).map((row) => ({
			...row,
			userEmail: 'old@example.com',
			notificationEmail: 'old@example.com'
		}));
		const patch = vi.fn().mockResolvedValue(undefined);
		const runAfter = vi.fn().mockResolvedValue(undefined);
		const ctx = {
			db: {
				query: vi.fn(() => ({ withIndex: vi.fn(() => ({ paginate: paginateOver(threads) })) })),
				patch
			},
			scheduler: { runAfter }
		};
		getAnyUserByIdMock.mockResolvedValue({ name: 'Ada New', email: 'new@example.com' });

		await syncUserProfileHandler._handler(ctx, {
			userId: 'user_1',
			userName: 'Ada New',
			userEmail: 'new@example.com',
			previousEmail: 'old@example.com'
		});
		// The trigger's own transaction stops after one page
		expect(patch).toHaveBeenCalledTimes(100);

		await drainScheduled(runAfter, ctx, {
			'support/threads:syncUserProfile': syncUserProfileHandler
		});

		expect(new Set(patch.mock.calls.map(([, id]) => id)).size).toBe(250);
		for (const [, , fields] of patch.mock.calls) {
			expect(fields).toMatchObject({
				userName: 'Ada New',
				userEmail: 'new@example.com',
				notificationEmail: 'new@example.com'
			});
		}
		expect(runAfter.mock.calls.map(([, , args]) => args.cursor)).toEqual(['100', '200']);
	});

	it('splits a page the byte cap left incomplete instead of skipping its threads', async () => {
		const threads = threadRows(250);
		const patch = vi.fn().mockResolvedValue(undefined);
		const runAfter = vi.fn().mockResolvedValue(undefined);
		const ctx = {
			db: {
				query: vi.fn(() => ({
					withIndex: vi.fn(() => ({ paginate: paginateOver(threads, 60) }))
				})),
				patch
			},
			scheduler: { runAfter }
		};
		getAnyUserByIdMock.mockResolvedValue({ name: 'Ada New', email: 'new@example.com' });

		await syncUserProfileHandler._handler(ctx, {
			userId: 'user_1',
			userName: 'Ada New',
			userEmail: 'new@example.com'
		});
		// The incomplete page is not written; its two halves are scheduled instead
		expect(patch).not.toHaveBeenCalled();
		expect(runAfter.mock.calls.map(([, , args]) => [args.cursor, args.endCursor])).toEqual([
			[undefined, '50'],
			['50', undefined]
		]);

		await drainScheduled(runAfter, ctx, {
			'support/threads:syncUserProfile': syncUserProfileHandler
		});

		expect(new Set(patch.mock.calls.map(([, id]) => id)).size).toBe(250);
		expect(patch).toHaveBeenCalledTimes(250);
	});

	it('finishes an address change with the newest profile when another change lands between its pages', async () => {
		const threads = threadRows(150).map((row) => ({
			...row,
			userEmail: 'old@example.com',
			notificationEmail: 'old@example.com'
		}));
		const patch = vi.fn().mockResolvedValue(undefined);
		const runAfter = vi.fn().mockResolvedValue(undefined);
		const ctx = {
			db: {
				query: vi.fn(() => ({ withIndex: vi.fn(() => ({ paginate: paginateOver(threads) })) })),
				patch
			},
			scheduler: { runAfter }
		};
		getAnyUserByIdMock.mockResolvedValue({ name: 'Ada Newer', email: 'newer@example.com' });

		await syncUserProfileHandler._handler(ctx, {
			userId: 'user_1',
			userName: 'Ada New',
			userEmail: 'new@example.com',
			previousEmail: 'old@example.com',
			cursor: '100'
		});

		expect(patch).toHaveBeenCalledTimes(50);
		for (const [, , fields] of patch.mock.calls) {
			expect(fields).toMatchObject({
				userName: 'Ada Newer',
				userEmail: 'newer@example.com',
				notificationEmail: 'newer@example.com'
			});
		}
	});

	it('writes nothing for an account deleted between two pages', async () => {
		const patch = vi.fn().mockResolvedValue(undefined);
		const runAfter = vi.fn().mockResolvedValue(undefined);
		const ctx = {
			db: {
				query: vi.fn(() => ({
					withIndex: vi.fn(() => ({ paginate: paginateOver(threadRows(250)) }))
				})),
				patch
			},
			scheduler: { runAfter }
		};
		getAnyUserByIdMock.mockResolvedValue(null);

		await syncUserProfileHandler._handler(ctx, {
			userId: 'user_1',
			userName: 'Ada New',
			userEmail: 'new@example.com',
			cursor: '100'
		});

		expect(patch).not.toHaveBeenCalled();
		expect(runAfter).not.toHaveBeenCalled();
	});
});
