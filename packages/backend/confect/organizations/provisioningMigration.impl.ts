import { FunctionImpl, GroupImpl } from '@confect/server';
import * as DateTime from 'effect/DateTime';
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
import databaseSchema from '../_generated/schema';
import { MutationCtx, QueryCtx, Scheduler } from '../_generated/services';
import { AccountUser, ensureOrganization } from './provisioning';
import provisioningMigration from './provisioningMigration.spec';

const PAGE_SIZE = 100;
const PAGE_DELAY = Duration.millis(250);

type Migration = Doc<'organizationProvisioningMigration'>;

const decodeUsers = Schema.decodeUnknownSync(
	Schema.Struct({
		page: Schema.Array(AccountUser),
		isDone: Schema.Boolean,
		continueCursor: Schema.String
	})
);

const withMutation = <A>(run: (ctx: ConvexMutationCtx) => Promise<A>) =>
	MutationCtx.use((ctx) => Effect.promise(() => run(ctx)));

const progress = (state: Pick<Migration, 'version' | 'status' | 'processed'>) => ({
	version: state.version,
	status: state.status,
	processed: state.processed
});

async function readMigration(ctx: ConvexQueryCtx) {
	return await ctx.db.query('organizationProvisioningMigration').unique();
}

async function hasLiveJob(ctx: ConvexMutationCtx, state: Migration) {
	const job = state.scheduledFnId ? await ctx.db.system.get(state.scheduledFnId) : null;
	return job !== null && (job.state.kind === 'pending' || job.state.kind === 'inProgress');
}

async function usersPage(ctx: ConvexMutationCtx, cursor: string | null, numItems: number) {
	return decodeUsers(
		await ctx.runQuery(components.betterAuth.adapter.findMany, {
			model: 'user',
			sortBy: { field: 'createdAt', direction: 'asc' },
			paginationOpts: { cursor, numItems, maximumBytesRead: 512 * 1024 }
		})
	);
}

async function openRun(ctx: ConvexMutationCtx) {
	const hasUsers = (await usersPage(ctx, null, 1)).page.length > 0;
	const status = hasUsers ? ('running' as const) : ('complete' as const);
	const id = await ctx.db.insert('organizationProvisioningMigration', {
		version: 1,
		status,
		cursor: null,
		processed: 0
	});
	return { id, status };
}

async function provisionPage(ctx: ConvexMutationCtx, state: Migration, cursor: string | null) {
	const result = await usersPage(ctx, cursor, PAGE_SIZE);
	for (const user of result.page) await ensureOrganization(ctx, user);
	return {
		cursor: result.continueCursor,
		isDone: result.isDone,
		processed: state.processed + result.page.length
	};
}

export default GroupImpl.make(databaseSchema, provisioningMigration).pipe(
	Layer.provide([
		FunctionImpl.make(databaseSchema, provisioningMigration, 'start', () =>
			Effect.gen(function* () {
				const existing = yield* withMutation(readMigration);
				const scheduler = yield* Scheduler;
				if (existing) {
					if (
						existing.status === 'running' &&
						!(yield* withMutation((ctx) => hasLiveJob(ctx, existing)))
					) {
						const scheduledFnId = yield* scheduler.runAt(
							DateTime.makeUnsafe(Date.now() + Duration.toMillis(PAGE_DELAY)),
							refs.internal.organizations.provisioningMigration.runPage,
							{ id: existing._id, cursor: existing.cursor }
						);
						yield* withMutation((ctx) =>
							ctx.db.patch('organizationProvisioningMigration', existing._id, { scheduledFnId })
						);
					}
					return progress(existing);
				}
				const { id, status } = yield* withMutation(openRun);
				if (status === 'running') {
					const scheduledFnId = yield* scheduler.runAfter(
						PAGE_DELAY,
						refs.internal.organizations.provisioningMigration.runPage,
						{ id, cursor: null }
					);
					yield* withMutation((ctx) =>
						ctx.db.patch('organizationProvisioningMigration', id, { scheduledFnId })
					);
				}
				return progress({ version: 1, status, processed: 0 });
			})
		),
		FunctionImpl.make(databaseSchema, provisioningMigration, 'status', () =>
			Effect.gen(function* () {
				const state = yield* QueryCtx.use((ctx) => Effect.promise(() => readMigration(ctx)));
				return state ? progress(state) : null;
			})
		),
		FunctionImpl.make(databaseSchema, provisioningMigration, 'runPage', (args) =>
			Effect.gen(function* () {
				const state = yield* withMutation((ctx) =>
					ctx.db.get('organizationProvisioningMigration', args.id)
				);
				if (!state || state.status !== 'running' || state.cursor !== args.cursor) return null;
				const page = yield* withMutation((ctx) => provisionPage(ctx, state, args.cursor));
				const scheduledFnId = page.isDone
					? undefined
					: yield* (yield* Scheduler).runAfter(
							PAGE_DELAY,
							refs.internal.organizations.provisioningMigration.runPage,
							{ id: args.id, cursor: page.cursor }
						);
				yield* withMutation((ctx) =>
					ctx.db.patch('organizationProvisioningMigration', args.id, {
						cursor: page.cursor,
						processed: page.processed,
						status: page.isDone ? 'complete' : 'running',
						scheduledFnId
					})
				);
				return null;
			})
		)
	]),
	GroupImpl.finalize
);
