import type { GenericMutationCtx } from 'convex/server';
import * as Schema from 'effect/Schema';
import { components } from '../../convex/_generated/api';
import type { DataModel } from '../../convex/_generated/dataModel';
import { isVisitor } from '../utils/visitor';
import { MemberRow, OrganizationRow } from './access';
import { organizationHooks } from './hooks';

type MutationCtx = GenericMutationCtx<DataModel>;

export const AccountUser = Schema.Struct({
	_id: Schema.String,
	name: Schema.String,
	email: Schema.String,
	emailVerified: Schema.Boolean,
	image: Schema.optionalKey(Schema.NullOr(Schema.String)),
	createdAt: Schema.Number,
	updatedAt: Schema.Number,
	isAnonymous: Schema.optionalKey(Schema.NullOr(Schema.Boolean))
});
export type AccountUser = typeof AccountUser.Type;

const decodeUser = Schema.decodeUnknownSync(Schema.NullOr(AccountUser));
const decodeOrganization = Schema.decodeUnknownSync(OrganizationRow);
const decodeMember = Schema.decodeUnknownSync(MemberRow);

const findOne = (
	ctx: Pick<MutationCtx, 'runQuery'>,
	model: 'user' | 'member' | 'organization',
	field: string,
	value: string
): Promise<unknown> =>
	ctx.runQuery(components.betterAuth.adapter.findOne, {
		model,
		where: [{ field, operator: 'eq', value }]
	});

export async function allocateSlug(ctx: Pick<MutationCtx, 'runQuery'>, userId: string) {
	const base = `u-${userId}`;
	let slug = base;
	for (let suffix = 2; (await findOne(ctx, 'organization', 'slug', slug)) !== null; suffix++) {
		slug = `${base}-${suffix}`;
	}
	return slug;
}

const organizationName = (user: AccountUser) => user.name.trim() || user.email.replace(/@.*$/, '');

export async function ensureOrganization(ctx: MutationCtx, user: AccountUser) {
	if (isVisitor(user)) return null;
	if ((await findOne(ctx, 'member', 'userId', user._id)) !== null) return null;
	const createdAt = Date.now();
	const organization = decodeOrganization(
		await ctx.runMutation(components.betterAuth.adapter.create, {
			input: {
				model: 'organization',
				data: {
					name: organizationName(user),
					slug: await allocateSlug(ctx, user._id),
					createdAt
				}
			}
		})
	);
	const member = decodeMember(
		await ctx.runMutation(components.betterAuth.adapter.create, {
			input: {
				model: 'member',
				data: { organizationId: organization._id, userId: user._id, role: 'owner', createdAt }
			}
		})
	);
	const {
		_id: organizationId,
		createdAt: organizationCreatedAt,
		...organizationFields
	} = organization;
	const { _id: memberId, createdAt: memberCreatedAt, ...memberFields } = member;
	await organizationHooks(ctx).afterCreateOrganization?.({
		organization: {
			...organizationFields,
			id: organizationId,
			createdAt: new Date(organizationCreatedAt)
		},
		member: { ...memberFields, id: memberId, createdAt: new Date(memberCreatedAt) },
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
	return organizationId;
}

export async function ensureAccountOrganization(ctx: MutationCtx, userId: string) {
	const user = decodeUser(await findOne(ctx, 'user', '_id', userId));
	return user === null ? null : ensureOrganization(ctx, user);
}
