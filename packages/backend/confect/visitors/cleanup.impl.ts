import { FunctionImpl, GroupImpl } from '@confect/server';
import { createFunctionHandle } from 'convex/server';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import { components, internal } from '../../convex/_generated/api';
import type { MutationCtx as ConvexMutationCtx } from '../../convex/_generated/server';
import refs from '../_generated/refs';
import databaseSchema from '../_generated/schema';
import { MutationCtx, Scheduler } from '../_generated/services';
import { requeueVisitor } from './cleanup';
import cleanup from './cleanup.spec';

/**
 * A visitor without support history is deleted once its row is this old and
 * none of its sessions is still valid. A visitor who returns later gets a fresh
 * visitor and loses nothing, because the old one owned nothing.
 */
export const VISITOR_RETENTION = Duration.days(7);

const PAGE_SIZE = 100;

const Visitor = Schema.Struct({ _id: Schema.String, updatedAt: Schema.Number });

const decodeVisitor = Schema.decodeUnknownOption(Visitor);

/**
 * A warm thread is the unused thread the support widget opens ahead of the
 * first message; the empty-thread sweep removes it. Warm threads sort last in
 * `by_user_warm`, so the first row is a used thread whenever one exists.
 */
async function ownsSupportHistory(ctx: ConvexMutationCtx, userId: string): Promise<boolean> {
	const thread = await ctx.db
		.query('supportThreads')
		.withIndex('by_user_warm', (q) => q.eq('userId', userId))
		.first();
	if (thread && thread.isWarm !== true) return true;
	const file = await ctx.db
		.query('fileOwners')
		.withIndex('by_ownerId', (q) => q.eq('ownerId', userId))
		.first();
	if (file) return true;
	const note = await ctx.db
		.query('internalUserNotes')
		.withIndex('by_user', (q) => q.eq('userId', userId))
		.first();
	return note !== null;
}

const Session = Schema.Struct({ expiresAt: Schema.Number });

const decodeSession = Schema.decodeUnknownOption(Session);

async function hasValidSession(ctx: ConvexMutationCtx, userId: string): Promise<boolean> {
	const sessions = await ctx.runQuery(components.betterAuth.adapter.findMany, {
		model: 'session',
		where: [{ field: 'userId', operator: 'eq', value: userId }],
		select: ['expiresAt'],
		paginationOpts: { cursor: null, numItems: PAGE_SIZE }
	});
	const now = Date.now();
	return (
		!sessions.isDone ||
		sessions.page.some((row: unknown) =>
			Option.match(decodeSession(row), {
				onNone: () => true,
				onSome: (session) => session.expiresAt >= now
			})
		)
	);
}

const authDeleteHandle = (): Promise<string> => createFunctionHandle(internal.auth.onDelete);

async function deleteVisitor(
	ctx: ConvexMutationCtx,
	userId: string,
	onDeleteHandle: string
): Promise<void> {
	for (;;) {
		const sessions = await ctx.runMutation(components.betterAuth.adapter.deleteMany, {
			input: { model: 'session', where: [{ field: 'userId', operator: 'eq', value: userId }] },
			paginationOpts: { cursor: null, numItems: PAGE_SIZE },
			onDeleteHandle
		});
		if (sessions.isDone) break;
	}
	await ctx.runMutation(components.betterAuth.adapter.deleteOne, {
		input: { model: 'user', where: [{ field: '_id', operator: 'eq', value: userId }] },
		onDeleteHandle
	});
}

export default GroupImpl.make(databaseSchema, cleanup).pipe(
	Layer.provide([
		FunctionImpl.make(databaseSchema, cleanup, 'deleteStaleVisitors', () =>
			Effect.gen(function* () {
				// Visitors are walked in `updatedAt` order from a stored watermark, so a
				// visitor kept for its support history is read once, not on every run.
				const ctx = yield* MutationCtx;
				const cutoff = Date.now() - Duration.toMillis(VISITOR_RETENTION);
				const state = yield* Effect.promise(() => ctx.db.query('visitorCleanup').first());
				const updatedSince = state?.updatedSince ?? 0;
				const page = yield* Effect.promise(() =>
					ctx.runQuery(components.betterAuth.adapter.findMany, {
						model: 'user',
						where: [
							{ field: 'isAnonymous', operator: 'eq', value: true },
							{ field: 'updatedAt', operator: 'gte', value: updatedSince, connector: 'AND' },
							{ field: 'updatedAt', operator: 'lt', value: cutoff, connector: 'AND' }
						],
						select: ['_id', 'updatedAt'],
						paginationOpts: { cursor: null, numItems: PAGE_SIZE }
					})
				);
				const visitors = page.page.flatMap((row: unknown) => Option.toArray(decodeVisitor(row)));
				const last = visitors.at(-1);
				if (!last) return { deleted: 0, kept: 0 };

				const onDeleteHandle = yield* Effect.promise(authDeleteHandle);
				let deleted = 0;
				for (const visitor of visitors) {
					if (yield* Effect.promise(() => ownsSupportHistory(ctx, visitor._id))) continue;
					if (yield* Effect.promise(() => hasValidSession(ctx, visitor._id))) {
						yield* Effect.promise(() => requeueVisitor(ctx, visitor._id));
						continue;
					}
					yield* Effect.promise(() => deleteVisitor(ctx, visitor._id, onDeleteHandle));
					deleted++;
				}

				const stalled = !page.isDone && last.updatedAt === updatedSince;
				const next = stalled ? updatedSince + 1 : last.updatedAt;
				if (!state) {
					yield* Effect.promise(() => ctx.db.insert('visitorCleanup', { updatedSince: next }));
				} else if (next !== updatedSince) {
					yield* Effect.promise(() =>
						ctx.db.patch('visitorCleanup', state._id, { updatedSince: next })
					);
				}
				if (!page.isDone) {
					yield* (yield* Scheduler).runAfter(
						Duration.zero,
						refs.internal.visitors.cleanup.deleteStaleVisitors,
						{}
					);
				}
				return { deleted, kept: visitors.length - deleted };
			})
		)
	]),
	GroupImpl.finalize
);
