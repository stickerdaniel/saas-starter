import { FunctionImpl, GroupImpl } from '@confect/server';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import { components } from '../../convex/_generated/api';
import type { MutationCtx as ConvexMutationCtx } from '../../convex/_generated/server';
import refs from '../_generated/refs';
import databaseSchema from '../_generated/schema';
import { isClosed } from '../account/lifecycle';
import { MutationCtx, Scheduler } from '../_generated/services';
import { SupportRefusal, type SupportRefusalCode } from '../errorCodecs';
import { ownerRow } from '../files/owners';
import VisitorAccessImpl from '../middleware/VisitorAccess.impl';
import { SupportOwner } from '../middleware/VisitorAccess.spec';
import { isAnonymousUser } from '../utils/anonymousUser';
import { requeueVisitor } from '../visitors/cleanup';
import { supportAgent } from './agent';
import { buildSupportSearchText } from './denormalization';
import { SUPPORT_ERROR_CODES } from './errors';
import migration from './migration.spec';
import { getSupportOwnerProfile } from './threadLifecycle';

type NewOwner = { id: string; userName?: string; userEmail?: string };

const MOVE_BATCH = 1_000;

// A visitor token lives 15 minutes, and an upload that started with one records
// its owner when the request ends.
const LATE_WRITE_WINDOW = Duration.minutes(30);

const refuse = (code: SupportRefusalCode) => Effect.fail(new SupportRefusal({ refusal: { code } }));

async function moveFileOwners(ctx: ConvexMutationCtx, fromId: string, toId: string) {
	const rows = await ctx.db
		.query('fileOwners')
		.withIndex('by_ownerId', (q) => q.eq('ownerId', fromId))
		.take(MOVE_BATCH + 1);
	for (const row of rows.slice(0, MOVE_BATCH)) {
		if (await ownerRow(ctx, row.fileId, toId)) {
			await ctx.db.delete('fileOwners', row._id);
		} else {
			await ctx.db.patch('fileOwners', row._id, { ownerId: toId });
		}
	}
	return { moved: Math.min(rows.length, MOVE_BATCH), more: rows.length > MOVE_BATCH };
}

async function moveNotes(ctx: ConvexMutationCtx, fromId: string, toId: string) {
	const notes = await ctx.db
		.query('internalUserNotes')
		.withIndex('by_user', (q) => q.eq('userId', fromId))
		.take(MOVE_BATCH + 1);
	for (const note of notes.slice(0, MOVE_BATCH)) {
		await ctx.db.patch('internalUserNotes', note._id, { userId: toId });
	}
	return notes.length > MOVE_BATCH;
}

async function moveThreads(ctx: ConvexMutationCtx, fromId: string, to: NewOwner) {
	// eslint-disable-next-line @convex-dev/no-collect-in-query -- Not capped over time: one global bucket (100/hour for all visitors) only slows anonymous thread creation; kept atomic because splitting lets a second account claim part of a history (see #1029)
	const supportThreads = await ctx.db
		.query('supportThreads')
		.withIndex('by_user_warm', (q) => q.eq('userId', fromId))
		.collect();

	let migratedCount = 0;
	for (const supportThread of supportThreads) {
		if (supportThread.isWarm) {
			try {
				await supportAgent.deleteThreadAsync(ctx, { threadId: supportThread.threadId });
			} catch {
				console.log({ code: 'warm_thread_delete_failed', threadId: supportThread.threadId });
				continue;
			}
			await ctx.db.delete('supportThreads', supportThread._id);
			continue;
		}

		await supportAgent.updateThreadMetadata(ctx, {
			threadId: supportThread.threadId,
			patch: { userId: to.id }
		});
		await ctx.db.patch('supportThreads', supportThread._id, {
			userId: to.id,
			userName: to.userName,
			userEmail: to.userEmail,
			searchText: buildSupportSearchText({
				title: supportThread.title,
				summary: supportThread.summary,
				lastMessage: supportThread.lastMessage,
				userName: to.userName,
				userEmail: to.userEmail
			}),
			notificationEmail: supportThread.notificationEmail || to.userEmail,
			updatedAt: Date.now()
		});
		migratedCount++;
	}

	return { found: supportThreads.length, migratedCount };
}

const pendingMove = (ctx: ConvexMutationCtx, fromId: string) =>
	ctx.db
		.query('historyMoves')
		.withIndex('by_fromId', (q) => q.eq('fromId', fromId))
		.first();

// A history that takes more than one batch belongs to its first destination
// until the last batch moves.
const moveOwnership = (fromId: string, to: NewOwner) =>
	Effect.gen(function* () {
		const ctx = yield* MutationCtx;
		const pending = yield* Effect.promise(() => pendingMove(ctx, fromId));
		if (pending && pending.toId !== to.id) return { movedFiles: 0, found: 0, migratedCount: 0 };
		const files = yield* Effect.promise(() => moveFileOwners(ctx, fromId, to.id));
		const moreNotes = yield* Effect.promise(() => moveNotes(ctx, fromId, to.id));
		const threads = yield* Effect.promise(() => moveThreads(ctx, fromId, to));
		const more = files.more || moreNotes;
		if (more && !pending) {
			yield* Effect.promise(() => ctx.db.insert('historyMoves', { fromId, toId: to.id }));
		}
		if (!more && pending) {
			yield* Effect.promise(() => ctx.db.delete('historyMoves', pending._id));
		}
		if (more) {
			yield* (yield* Scheduler).runAfter(
				Duration.zero,
				refs.internal.support.migration.moveHistory,
				{
					fromId,
					toId: to.id
				}
			);
		}
		return { movedFiles: files.moved, ...threads };
	});

const ownerProfile = (ownerId: string, isVisitor: boolean) =>
	Effect.gen(function* () {
		const ctx = yield* MutationCtx;
		return yield* Effect.promise(() => getSupportOwnerProfile(ctx, ownerId, isVisitor));
	});

export default GroupImpl.make(databaseSchema, migration).pipe(
	Layer.provide([
		FunctionImpl.make(databaseSchema, migration, 'claimLegacyThreads', ({ legacyUserId }) =>
			Effect.gen(function* () {
				const owner = yield* SupportOwner;
				if (Option.isNone(owner)) {
					return yield* refuse(SUPPORT_ERROR_CODES.authenticationRequired);
				}
				if (!isAnonymousUser(legacyUserId)) {
					return yield* refuse(SUPPORT_ERROR_CODES.anonymousUserInvalid);
				}
				const { ownerId, isAnonymous } = owner.value;
				const profile = yield* ownerProfile(ownerId, isAnonymous);
				const moved = yield* moveOwnership(legacyUserId, { id: ownerId, ...profile });
				if (moved.found === 0 && moved.movedFiles === 0) {
					return yield* refuse(SUPPORT_ERROR_CODES.anonymousUserInvalid);
				}
				return { migratedCount: moved.migratedCount };
			})
		),
		FunctionImpl.make(databaseSchema, migration, 'migrateAnonymousTickets', () =>
			Effect.gen(function* () {
				return yield* refuse(SUPPORT_ERROR_CODES.anonymousUserInvalid);
			})
		),
		FunctionImpl.make(databaseSchema, migration, 'linkVisitor', ({ visitorId, accountId }) =>
			Effect.gen(function* () {
				const ctx = yield* MutationCtx;
				const account = yield* Effect.promise(() =>
					ctx.runQuery(components.betterAuth.adapter.findOne, {
						model: 'user',
						where: [{ field: '_id', operator: 'eq', value: accountId }],
						select: ['closedAt']
					})
				);
				if (account !== null && isClosed(account)) return { migratedCount: 0 };
				const profile = yield* ownerProfile(accountId, false);
				const moved = yield* moveOwnership(visitorId, { id: accountId, ...profile });
				yield* Effect.promise(() => requeueVisitor(ctx, visitorId));
				yield* (yield* Scheduler).runAfter(
					LATE_WRITE_WINDOW,
					refs.internal.support.migration.moveHistory,
					{ fromId: visitorId, toId: accountId }
				);
				return { migratedCount: moved.migratedCount };
			})
		),
		FunctionImpl.make(databaseSchema, migration, 'moveHistory', ({ fromId, toId }) =>
			Effect.gen(function* () {
				const profile = yield* ownerProfile(toId, false);
				yield* moveOwnership(fromId, { id: toId, ...profile });
				return null;
			})
		)
	]),
	Layer.provide(VisitorAccessImpl),
	GroupImpl.finalize
);
