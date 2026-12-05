import { components } from '../../convex/_generated/api';
import type { MutationCtx } from '../../convex/_generated/server';

/**
 * The visitor cleanup walks visitors by `updatedAt` from a watermark and passes
 * a visitor it keeps. A fresh `updatedAt` brings that visitor back to it once
 * the reason to keep it may have ended.
 */
export async function requeueVisitor(ctx: MutationCtx, visitorId: string): Promise<void> {
	await ctx.runMutation(components.betterAuth.adapter.updateOne, {
		input: {
			model: 'user',
			where: [{ field: '_id', operator: 'eq', value: visitorId }],
			update: { updatedAt: Date.now() }
		}
	});
}
