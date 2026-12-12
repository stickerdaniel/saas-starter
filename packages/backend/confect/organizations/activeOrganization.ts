import type { GenericCtx } from '@convex-dev/better-auth';
import * as Schema from 'effect/Schema';
import { components } from '../../convex/_generated/api';
import type { DataModel } from '../../convex/_generated/dataModel';
import { MemberRow } from './access';

type Reader = Pick<GenericCtx<DataModel>, 'runQuery'>;

export type OrganizationPreference = (
	ctx: Reader,
	organizationId: string
) => boolean | Promise<boolean>;

const MEMBERSHIP_PAGE_SIZE = 100;

const MemberPage = Schema.Struct({
	page: Schema.Array(MemberRow),
	isDone: Schema.Boolean,
	continueCursor: Schema.String
});

const decodeMemberPage = Schema.decodeUnknownSync(MemberPage);

const memberPage = async (
	ctx: Reader,
	field: 'userId' | 'organizationId',
	value: string,
	numItems: number,
	cursor: string | null
) =>
	decodeMemberPage(
		await ctx.runQuery(components.betterAuth.adapter.findMany, {
			model: 'member',
			where: [{ field, operator: 'eq', value }],
			sortBy: { field: 'createdAt', direction: 'asc' },
			paginationOpts: { cursor, numItems }
		})
	);

const isShared = async (ctx: Reader, organizationId: string) =>
	(await memberPage(ctx, 'organizationId', organizationId, 2, null)).page.length > 1;

export const startMembership = async (
	ctx: Reader,
	userId: string,
	preference?: OrganizationPreference
): Promise<MemberRow | undefined> => {
	let earliest: MemberRow | undefined;
	let shared: MemberRow | undefined;
	let cursor: string | null = null;
	for (;;) {
		const memberships = await memberPage(ctx, 'userId', userId, MEMBERSHIP_PAGE_SIZE, cursor);
		for (const membership of memberships.page) {
			earliest ??= membership;
			if (preference && (await preference(ctx, membership.organizationId))) return membership;
			if (!shared && (await isShared(ctx, membership.organizationId))) shared = membership;
			if (shared && !preference) return shared;
		}
		if (memberships.isDone) return shared ?? earliest;
		cursor = memberships.continueCursor;
	}
};
