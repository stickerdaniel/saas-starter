import { FunctionImpl, GroupImpl } from '@confect/server';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import { ORGANIZATION_CONFIG } from '@repo/product-config/src/config/organizations.ts';
import databaseSchema from '../_generated/schema';
import { QueryCtx } from '../_generated/services';
import { isClosed } from '../account/lifecycle';
import { OrganizationRefusal } from '../errorCodecs';
import RequireMembershipImpl from '../middleware/RequireMembership.impl';
import { CurrentOrganization } from '../middleware/RequireMembership.spec';
import RequireUserImpl from '../middleware/RequireUser.impl';
import { CurrentUser } from '../middleware/RequireUser.spec';
import {
	InvitationRow,
	MemberRow,
	OrganizationRow,
	UserRow,
	activeMembership,
	allRows,
	type ComponentReader,
	eq,
	findRow,
	hasRole,
	requireOrganizationMember
} from './access';
import queries from './queries.spec';

const refuse = (code: OrganizationRefusal['code']) =>
	Effect.fail(new OrganizationRefusal({ code }));

const admitCaller = Effect.gen(function* () {
	if (!ORGANIZATION_CONFIG.collaboration) return yield* refuse('ORGANIZATIONS_DISABLED');
	return yield* QueryCtx;
});

const organizationDetail = (ctx: Pick<ComponentReader, 'runQuery'>, caller: MemberRow) =>
	Effect.gen(function* () {
		const { organizationId } = caller;
		const organization = yield* findRow(
			ctx,
			'organization',
			[eq('_id', organizationId)],
			OrganizationRow
		);
		if (Option.isNone(organization)) return yield* refuse('ORGANIZATION_NOT_FOUND');
		const manages = hasRole(caller, ['owner', 'admin']);
		const memberRows = yield* allRows(
			ctx,
			'member',
			[eq('organizationId', organizationId)],
			MemberRow
		);
		const members = yield* Effect.forEach(memberRows, (member) =>
			findRow(ctx, 'user', [eq('_id', member.userId)], UserRow).pipe(
				Effect.map(
					Option.map((user) => ({
						id: member._id,
						userId: member.userId,
						name: user.name,
						image: user.image ?? null,
						email: manages ? user.email : null,
						role: member.role,
						closed: isClosed(user),
						createdAt: member.createdAt
					}))
				)
			)
		);
		const invitations = manages
			? yield* allRows(
					ctx,
					'invitation',
					[eq('organizationId', organizationId), eq('status', 'pending')],
					InvitationRow
				)
			: [];
		return {
			organization: {
				id: organization.value._id,
				name: organization.value.name,
				slug: organization.value.slug,
				logo: organization.value.logo ?? null,
				createdAt: organization.value.createdAt
			},
			memberId: caller._id,
			role: caller.role,
			members: members.flatMap(Option.toArray),
			invitations: invitations.map((invitation) => ({
				id: invitation._id,
				email: invitation.email,
				role: invitation.role ?? null,
				expiresAt: invitation.expiresAt,
				inviterId: invitation.inviterId
			}))
		};
	});

export default GroupImpl.make(databaseSchema, queries).pipe(
	Layer.provide([
		FunctionImpl.make(databaseSchema, queries, 'overview', () =>
			Effect.gen(function* () {
				const ctx = yield* admitCaller;
				const user = yield* CurrentUser;
				const memberships = yield* allRows(ctx, 'member', [eq('userId', user._id)], MemberRow);
				const organizations = yield* Effect.forEach(memberships, (member) =>
					findRow(ctx, 'organization', [eq('_id', member.organizationId)], OrganizationRow).pipe(
						Effect.map(
							Option.map((organization) => ({
								id: organization._id,
								name: organization.name,
								slug: organization.slug,
								logo: organization.logo ?? null,
								memberId: member._id,
								role: member.role
							}))
						)
					)
				);
				const active = yield* activeMembership(ctx, user._id);
				return {
					organizations: organizations.flatMap(Option.toArray),
					activeOrganizationId: Option.match(active, {
						onNone: () => null,
						onSome: (member) => member.organizationId
					})
				};
			})
		),
		FunctionImpl.make(databaseSchema, queries, 'invitation', ({ invitationId }) =>
			Effect.gen(function* () {
				const ctx = yield* admitCaller;
				const user = yield* CurrentUser;
				const invitation = yield* findRow(
					ctx,
					'invitation',
					[eq('_id', invitationId)],
					InvitationRow
				);
				if (Option.isNone(invitation)) return yield* refuse('INVITATION_NOT_FOUND');
				if (invitation.value.email.toLowerCase() !== user.email.toLowerCase()) {
					return yield* refuse('YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION');
				}
				const organization = yield* findRow(
					ctx,
					'organization',
					[eq('_id', invitation.value.organizationId)],
					OrganizationRow
				);
				if (Option.isNone(organization)) return yield* refuse('ORGANIZATION_NOT_FOUND');
				const inviter = yield* findRow(
					ctx,
					'user',
					[eq('_id', invitation.value.inviterId)],
					UserRow
				);
				return {
					id: invitation.value._id,
					organization: {
						id: organization.value._id,
						name: organization.value.name,
						slug: organization.value.slug,
						logo: organization.value.logo ?? null
					},
					inviterName: Option.match(inviter, {
						onNone: () => null,
						onSome: ({ name }) => name
					}),
					role: invitation.value.role ?? null,
					status: invitation.value.status,
					expiresAt: invitation.value.expiresAt
				};
			})
		),
		FunctionImpl.make(databaseSchema, queries, 'current', () =>
			Effect.gen(function* () {
				const ctx = yield* admitCaller;
				const { member } = yield* CurrentOrganization;
				return yield* organizationDetail(ctx, member);
			})
		),
		FunctionImpl.make(databaseSchema, queries, 'detail', ({ organizationId }) =>
			Effect.gen(function* () {
				const ctx = yield* admitCaller;
				const { _id: userId } = yield* CurrentUser;
				const caller = yield* requireOrganizationMember(ctx, userId, organizationId);
				return yield* organizationDetail(ctx, caller);
			})
		)
	]),
	Layer.provide(RequireMembershipImpl),
	Layer.provide(RequireUserImpl),
	GroupImpl.finalize
);
