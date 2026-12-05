import { FunctionImpl, GroupImpl } from '@confect/server';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import { components } from '../../convex/_generated/api';
import type { MutationCtx as ConvexMutationCtx } from '../../convex/_generated/server';
import databaseSchema from '../_generated/schema';
import { MutationCtx } from '../_generated/services';
import { SupportRefusal, type SupportRefusalCode } from '../errorCodecs';
import { ownerRow } from '../files/owners';
import VisitorAccessImpl from '../middleware/VisitorAccess.impl';
import { SupportOwner } from '../middleware/VisitorAccess.spec';
import { isAnonymousUser } from '../utils/anonymousUser';
import { supportAgent } from './agent';
import { buildSupportSearchText } from './denormalization';
import { SUPPORT_ERROR_CODES } from './errors';
import migration from './migration.spec';
import { getSupportOwnerProfile } from './threadLifecycle';

type NewOwner = { id: string; userName?: string; userEmail?: string };

const MAX_MOVED_ROWS = 1_000;

const refuse = (code: SupportRefusalCode) => Effect.fail(new SupportRefusal({ refusal: { code } }));

async function moveFileOwners(ctx: ConvexMutationCtx, fromId: string, toId: string) {
	const rows = await ctx.db
		.query('fileOwners')
		.withIndex('by_ownerId', (q) => q.eq('ownerId', fromId))
		.take(MAX_MOVED_ROWS + 1);
	if (rows.length > MAX_MOVED_ROWS) return null;
	for (const row of rows) {
		if (await ownerRow(ctx, row.fileId, toId)) {
			await ctx.db.delete('fileOwners', row._id);
		} else {
			await ctx.db.patch('fileOwners', row._id, { ownerId: toId });
		}
	}
	return rows.length;
}

async function moveNotes(ctx: ConvexMutationCtx, fromId: string, toId: string) {
	const notes = await ctx.db
		.query('internalUserNotes')
		.withIndex('by_user', (q) => q.eq('userId', fromId))
		.take(MAX_MOVED_ROWS);
	for (const note of notes) await ctx.db.patch('internalUserNotes', note._id, { userId: toId });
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

// The visitor cleanup walks visitors by `updatedAt` and passes a visitor it kept
// for its history; a fresh `updatedAt` brings the now empty visitor back to it.
async function requeueVisitorCleanup(ctx: ConvexMutationCtx, visitorId: string) {
	await ctx.runMutation(components.betterAuth.adapter.updateOne, {
		input: {
			model: 'user',
			where: [{ field: '_id', operator: 'eq', value: visitorId }],
			update: { updatedAt: Date.now() }
		}
	});
}

const moveOwnership = (fromId: string, to: NewOwner) =>
	Effect.gen(function* () {
		const ctx = yield* MutationCtx;
		const movedFiles = yield* Effect.promise(() => moveFileOwners(ctx, fromId, to.id));
		if (movedFiles === null) return yield* refuse(SUPPORT_ERROR_CODES.migrationTooManyFiles);
		yield* Effect.promise(() => moveNotes(ctx, fromId, to.id));
		const threads = yield* Effect.promise(() => moveThreads(ctx, fromId, to));
		return { movedFiles, ...threads };
	});

export default GroupImpl.make(databaseSchema, migration).pipe(
	Layer.provide([
		FunctionImpl.make(databaseSchema, migration, 'claimLegacyThreads', ({ legacyUserId }) =>
			Effect.gen(function* () {
				const owner = yield* SupportOwner;
				if (Option.isNone(owner) || !owner.value.isAnonymous) {
					return yield* refuse(SUPPORT_ERROR_CODES.authenticationRequired);
				}
				if (!isAnonymousUser(legacyUserId)) {
					return yield* refuse(SUPPORT_ERROR_CODES.anonymousUserInvalid);
				}
				const moved = yield* moveOwnership(legacyUserId, { id: owner.value.ownerId });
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
				const profile = yield* Effect.promise(() => getSupportOwnerProfile(ctx, accountId, false));
				const moved = yield* moveOwnership(visitorId, { id: accountId, ...profile });
				yield* Effect.promise(() => requeueVisitorCleanup(ctx, visitorId));
				return { migratedCount: moved.migratedCount };
			})
		)
	]),
	Layer.provide(VisitorAccessImpl),
	GroupImpl.finalize
);
