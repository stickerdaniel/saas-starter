import type { GenericMutationCtx } from 'convex/server';
import * as Schema from 'effect/Schema';
import { components } from '../../convex/_generated/api';
import type { DataModel } from '../../convex/_generated/dataModel';
import { MemberRow, OrganizationRow } from './access';
import { organizationHooks } from './hooks';

type MutationCtx = GenericMutationCtx<DataModel>;

type DeletedUser = {
	_id: string;
	name: string;
	email: string;
	emailVerified: boolean;
	image?: string | null;
	createdAt: number;
	updatedAt: number;
};

type Page = { isDone: boolean; continueCursor: string };

const PAGE_SIZE = 100;

const decodeMembers = Schema.decodeUnknownSync(Schema.Array(MemberRow));
const decodeOrganization = Schema.decodeUnknownSync(Schema.NullOr(OrganizationRow));

const untilDone = async (page: (cursor: string | null) => Promise<Page>) => {
	let cursor: string | null = null;
	for (;;) {
		const result = await page(cursor);
		if (result.isDone) return;
		cursor = result.continueCursor;
	}
};

const membershipsOf = async (ctx: MutationCtx, userId: string) => {
	const memberships: MemberRow[] = [];
	await untilDone(async (cursor) => {
		const result = await ctx.runQuery(components.betterAuth.adapter.findMany, {
			model: 'member',
			where: [{ field: 'userId', operator: 'eq', value: userId }],
			paginationOpts: { cursor, numItems: PAGE_SIZE }
		});
		memberships.push(...decodeMembers(result.page));
		return result;
	});
	return memberships;
};

const deleteOrganization = async (ctx: MutationCtx, organizationId: string, user: DeletedUser) => {
	const remaining = await ctx.runQuery(components.betterAuth.adapter.findOne, {
		model: 'member',
		where: [{ field: 'organizationId', operator: 'eq', value: organizationId }]
	});
	if (remaining) return;
	const organization = decodeOrganization(
		await ctx.runQuery(components.betterAuth.adapter.findOne, {
			model: 'organization',
			where: [{ field: '_id', operator: 'eq', value: organizationId }]
		})
	);
	if (!organization) return;
	await untilDone((cursor) =>
		ctx.runMutation(components.betterAuth.adapter.deleteMany, {
			input: {
				model: 'invitation',
				where: [{ field: 'organizationId', operator: 'eq', value: organizationId }]
			},
			paginationOpts: { cursor, numItems: PAGE_SIZE }
		})
	);
	await ctx.runMutation(components.betterAuth.adapter.deleteOne, {
		input: {
			model: 'organization',
			where: [{ field: '_id', operator: 'eq', value: organizationId }]
		}
	});
	const { _id: id, createdAt, ...rest } = organization;
	await organizationHooks(ctx).afterDeleteOrganization?.({
		organization: { ...rest, id, createdAt: new Date(createdAt) },
		user: {
			id: user._id,
			name: user.name,
			email: user.email,
			emailVerified: user.emailVerified,
			image: user.image,
			createdAt: new Date(user.createdAt),
			updatedAt: new Date(user.updatedAt)
		}
	});
};

export async function eraseOrganizationMemberships(ctx: MutationCtx, user: DeletedUser) {
	const memberships = await membershipsOf(ctx, user._id);
	await untilDone((cursor) =>
		ctx.runMutation(components.betterAuth.adapter.deleteMany, {
			input: { model: 'member', where: [{ field: 'userId', operator: 'eq', value: user._id }] },
			paginationOpts: { cursor, numItems: PAGE_SIZE }
		})
	);
	await untilDone((cursor) =>
		ctx.runMutation(components.betterAuth.adapter.deleteMany, {
			input: {
				model: 'invitation',
				where: [
					{ field: 'inviterId', operator: 'eq', value: user._id },
					{ field: 'status', operator: 'eq', value: 'pending' }
				]
			},
			paginationOpts: { cursor, numItems: PAGE_SIZE }
		})
	);
	for (const organizationId of new Set(memberships.map((member) => member.organizationId))) {
		await deleteOrganization(ctx, organizationId, user);
	}
}
