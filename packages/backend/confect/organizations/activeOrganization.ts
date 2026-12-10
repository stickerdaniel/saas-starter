import type { GenericCtx } from '@convex-dev/better-auth';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import { components } from '../../convex/_generated/api';
import type { DataModel } from '../../convex/_generated/dataModel';

const MembershipPage = Schema.Struct({
	page: Schema.Array(Schema.Struct({ organizationId: Schema.String }))
});

const decodeMembershipPage = Schema.decodeUnknownOption(MembershipPage);

export const earliestOrganizationId = async (ctx: GenericCtx<DataModel>, userId: string) => {
	const result: unknown = await ctx.runQuery(components.betterAuth.adapter.findMany, {
		model: 'member',
		where: [{ field: 'userId', operator: 'eq', value: userId }],
		sortBy: { field: 'createdAt', direction: 'asc' },
		paginationOpts: { cursor: null, numItems: 1 }
	});
	return Option.match(decodeMembershipPage(result), {
		onNone: () => undefined,
		onSome: ({ page }) => page[0]?.organizationId
	});
};
