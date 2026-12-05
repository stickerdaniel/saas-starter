import type { GenericMutationCtx } from 'convex/server';
import { components } from '../../convex/_generated/api';
import type { DataModel } from '../../convex/_generated/dataModel';
import type { QueryCtx } from '../../convex/_generated/server';
import { isVisitor } from '../utils/visitor';

type SessionActivity = { userId: string; updatedAt: number | Date };

/**
 * Keeps one row per account with the newest `updatedAt` of its sessions, so the
 * dashboard counts active accounts without reading sessions or visitor rows.
 */
export async function recordSessionActivity(
	ctx: GenericMutationCtx<DataModel>,
	session: SessionActivity
): Promise<void> {
	const lastActiveAt = new Date(session.updatedAt).getTime();
	const row = await ctx.db
		.query('accountActivity')
		.withIndex('by_userId', (q) => q.eq('userId', session.userId))
		.unique();
	if (row) {
		if (lastActiveAt > row.lastActiveAt) {
			await ctx.db.patch('accountActivity', row._id, { lastActiveAt });
		}
		return;
	}
	const user = await ctx.runQuery(components.betterAuth.adapter.findOne, {
		model: 'user',
		where: [{ field: '_id', operator: 'eq', value: session.userId }],
		select: ['isAnonymous']
	});
	if (!user || isVisitor(user)) return;
	await ctx.db.insert('accountActivity', { userId: session.userId, lastActiveAt });
}

export async function eraseAccountActivity(
	ctx: GenericMutationCtx<DataModel>,
	userId: string
): Promise<void> {
	const row = await ctx.db
		.query('accountActivity')
		.withIndex('by_userId', (q) => q.eq('userId', userId))
		.unique();
	if (row) await ctx.db.delete('accountActivity', row._id);
}

export async function countActiveAccounts(ctx: QueryCtx, since: number): Promise<number> {
	let count = 0;
	for await (const _row of ctx.db
		.query('accountActivity')
		.withIndex('by_lastActiveAt', (q) => q.gt('lastActiveAt', since))) {
		count++;
	}
	return count;
}
