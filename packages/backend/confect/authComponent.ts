import type { GenericCtx } from '@convex-dev/better-auth';
import { ConvexError } from 'convex/values';
import { components } from '../convex/_generated/api';
import type { DataModel } from '../convex/_generated/dataModel';
import { resolveCaller, type AuthUser } from './account/lifecycle';

export const authComponent = {
	safeGetAuthUser: resolveCaller,
	getAuthUser: async (ctx: GenericCtx<DataModel>) => {
		const user = await resolveCaller(ctx);
		if (!user) throw new ConvexError('Unauthenticated');
		return user;
	},
	getAnyUserById: async (ctx: GenericCtx<DataModel>, userId: string) =>
		(await ctx.runQuery(components.betterAuth.adapter.findOne, {
			model: 'user',
			where: [{ field: '_id', operator: 'eq', value: userId }]
		})) as AuthUser | null
};
