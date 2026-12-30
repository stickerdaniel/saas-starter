import { FunctionImpl, GroupImpl } from '../_generated/server';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import { components } from '../../convex/_generated/api';
import type { Doc } from '../../convex/_generated/dataModel';
import type {
	MutationCtx as ConvexMutationCtx,
	QueryCtx as ConvexQueryCtx
} from '../../convex/_generated/server';
import refs from '../_generated/refs';
import { MutationCtx, QueryCtx, Scheduler } from '../_generated/services';
import sessionDataMigration from './sessionDataMigration.spec';

const PAGE_SIZE = 100;
const PAGE_DELAY = Duration.millis(250);

type Migration = Doc<'visitorSessionDataMigration'>;

const decodeVisitors = Schema.decodeUnknownSync(
	Schema.Struct({
		page: Schema.Array(Schema.Struct({ _id: Schema.String })),
		isDone: Schema.Boolean,
		continueCursor: Schema.String
	})
);

const decodeBatch = Schema.decodeUnknownSync(
	Schema.Struct({ isDone: Schema.Boolean, continueCursor: Schema.String })
);

const withMutation = <A>(run: (ctx: ConvexMutationCtx) => Promise<A>) =>
	MutationCtx.use((ctx) => Effect.promise(() => run(ctx)));

const progress = ({ version, status, processed }: Migration) => ({ version, status, processed });

const readMigration = (ctx: ConvexQueryCtx) => ctx.db.query('visitorSessionDataMigration').unique();

async function hasLiveJob(ctx: ConvexMutationCtx, state: Migration) {
	const job = state.scheduledFnId ? await ctx.db.system.get(state.scheduledFnId) : null;
	return job !== null && (job.state.kind === 'pending' || job.state.kind === 'inProgress');
}

async function visitorsPage(ctx: ConvexMutationCtx, cursor: string | null, numItems: number) {
	return decodeVisitors(
		await ctx.runQuery(components.betterAuth.adapter.findMany, {
			model: 'user',
			where: [{ field: 'isAnonymous', operator: 'eq', value: true }],
			sortBy: { field: 'updatedAt', direction: 'asc' },
			select: ['_id'],
			paginationOpts: { cursor, numItems, maximumBytesRead: 512 * 1024 }
		})
	);
}

async function openRun(ctx: ConvexMutationCtx): Promise<Migration> {
	const hasVisitors = (await visitorsPage(ctx, null, 1)).page.length > 0;
	const id = await ctx.db.insert('visitorSessionDataMigration', {
		version: 1,
		status: hasVisitors ? 'running' : 'complete',
		cursor: null,
		processed: 0
	});
	return (await ctx.db.get('visitorSessionDataMigration', id))!;
}

// `updatedAt` stays as it is: the visitor cleanup reads the last visit from it.
async function clearSessions(ctx: ConvexMutationCtx, userId: string) {
	let cursor: string | null = null;
	do {
		const batch = decodeBatch(
			await ctx.runMutation(components.betterAuth.adapter.updateMany, {
				input: {
					model: 'session',
					where: [{ field: 'userId', operator: 'eq', value: userId }],
					update: { ipAddress: null, userAgent: null }
				},
				paginationOpts: { cursor, numItems: PAGE_SIZE }
			})
		);
		cursor = batch.isDone ? null : batch.continueCursor;
	} while (cursor !== null);
}

async function clearPage(ctx: ConvexMutationCtx, state: Migration) {
	const visitors = await visitorsPage(ctx, state.cursor, PAGE_SIZE);
	for (const { _id } of visitors.page) await clearSessions(ctx, _id);
	await ctx.db.patch('visitorSessionDataMigration', state._id, {
		cursor: visitors.continueCursor,
		processed: state.processed + visitors.page.length,
		status: visitors.isDone ? 'complete' : 'running',
		scheduledFnId: undefined
	});
	return visitors;
}

const schedulePage = (id: Migration['_id'], cursor: string | null) =>
	Effect.gen(function* () {
		const scheduledFnId = yield* (yield* Scheduler).runAfter(
			PAGE_DELAY,
			refs.internal.visitors.sessionDataMigration.runPage,
			{ id, cursor }
		);
		yield* withMutation((ctx) =>
			ctx.db.patch('visitorSessionDataMigration', id, { scheduledFnId })
		);
	});

export default GroupImpl.make(sessionDataMigration).pipe(
	Layer.provide([
		FunctionImpl.make(sessionDataMigration, 'start', () =>
			Effect.gen(function* () {
				const state = yield* withMutation(
					async (ctx) => (await readMigration(ctx)) ?? (await openRun(ctx))
				);
				if (state.status === 'running' && !(yield* withMutation((ctx) => hasLiveJob(ctx, state))))
					yield* schedulePage(state._id, state.cursor);
				return progress(state);
			})
		),
		FunctionImpl.make(sessionDataMigration, 'status', () =>
			Effect.gen(function* () {
				const state = yield* QueryCtx.use((ctx) => Effect.promise(() => readMigration(ctx)));
				return state ? progress(state) : null;
			})
		),
		FunctionImpl.make(sessionDataMigration, 'runPage', ({ id, cursor }) =>
			Effect.gen(function* () {
				const state = yield* withMutation((ctx) => ctx.db.get('visitorSessionDataMigration', id));
				if (!state || state.status !== 'running' || state.cursor !== cursor) return null;
				const page = yield* withMutation((ctx) => clearPage(ctx, state));
				if (!page.isDone) yield* schedulePage(id, page.continueCursor);
				return null;
			})
		)
	]),
	GroupImpl.finalize
);
