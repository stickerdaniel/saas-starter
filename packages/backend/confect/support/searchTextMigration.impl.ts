import { FunctionImpl, GroupImpl } from '../_generated/server';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import type { Doc } from '../../convex/_generated/dataModel';
import type {
	MutationCtx as ConvexMutationCtx,
	QueryCtx as ConvexQueryCtx
} from '../../convex/_generated/server';
import refs from '../_generated/refs';
import { MutationCtx, QueryCtx, Scheduler } from '../_generated/services';
import { buildSupportSearchText } from './denormalization';
import searchTextMigration from './searchTextMigration.spec';

const PAGE_DELAY = Duration.millis(250);

type Migration = Doc<'supportSearchTextMigration'>;

const withMutation = <A>(run: (ctx: ConvexMutationCtx) => Promise<A>) =>
	MutationCtx.use((ctx) => Effect.promise(() => run(ctx)));

const progress = ({ version, status, processed }: Migration) => ({ version, status, processed });

const readMigration = (ctx: ConvexQueryCtx) => ctx.db.query('supportSearchTextMigration').unique();

async function hasLiveJob(ctx: ConvexMutationCtx, state: Migration) {
	const job = state.scheduledFnId ? await ctx.db.system.get(state.scheduledFnId) : null;
	return job !== null && (job.state.kind === 'pending' || job.state.kind === 'inProgress');
}

async function openRun(ctx: ConvexMutationCtx): Promise<Migration> {
	const hasThreads = (await ctx.db.query('supportThreads').first()) !== null;
	const id = await ctx.db.insert('supportSearchTextMigration', {
		version: 1,
		status: hasThreads ? 'running' : 'complete',
		cursor: null,
		processed: 0
	});
	return (await ctx.db.get('supportSearchTextMigration', id))!;
}

async function rebuildPage(ctx: ConvexMutationCtx, state: Migration) {
	const threads = await ctx.db.query('supportThreads').paginate({
		cursor: state.cursor,
		numItems: 100,
		maximumBytesRead: 2 * 1024 * 1024
	});
	for (const thread of threads.page) {
		const searchText = buildSupportSearchText({
			...thread,
			notificationEmail: thread.notificationEmail
		});
		if (thread.searchText !== searchText) {
			await ctx.db.patch('supportThreads', thread._id, { searchText });
		}
	}
	await ctx.db.patch('supportSearchTextMigration', state._id, {
		cursor: threads.continueCursor,
		processed: state.processed + threads.page.length,
		status: threads.isDone ? 'complete' : 'running',
		scheduledFnId: undefined
	});
	return threads;
}

const schedulePage = (id: Migration['_id'], cursor: string | null) =>
	Effect.gen(function* () {
		const scheduledFnId = yield* (yield* Scheduler).runAfter(
			PAGE_DELAY,
			refs.internal.support.searchTextMigration.runPage,
			{ id, cursor }
		);
		yield* withMutation((ctx) => ctx.db.patch('supportSearchTextMigration', id, { scheduledFnId }));
	});

export default GroupImpl.make(searchTextMigration).pipe(
	Layer.provide([
		FunctionImpl.make(searchTextMigration, 'start', () =>
			Effect.gen(function* () {
				const state = yield* withMutation(
					async (ctx) => (await readMigration(ctx)) ?? (await openRun(ctx))
				);
				if (state.status === 'running' && !(yield* withMutation((ctx) => hasLiveJob(ctx, state))))
					yield* schedulePage(state._id, state.cursor);
				return progress(state);
			})
		),
		FunctionImpl.make(searchTextMigration, 'status', () =>
			Effect.gen(function* () {
				const state = yield* QueryCtx.use((ctx) => Effect.promise(() => readMigration(ctx)));
				return state ? progress(state) : null;
			})
		),
		FunctionImpl.make(searchTextMigration, 'runPage', ({ id, cursor }) =>
			Effect.gen(function* () {
				const state = yield* withMutation((ctx) => ctx.db.get('supportSearchTextMigration', id));
				if (!state || state.status !== 'running' || state.cursor !== cursor) return null;
				const page = yield* withMutation((ctx) => rebuildPage(ctx, state));
				if (!page.isDone) yield* schedulePage(id, page.continueCursor);
				return null;
			})
		)
	]),
	GroupImpl.finalize
);
