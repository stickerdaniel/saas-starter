import { FunctionImpl, GroupImpl } from '@confect/server';
import type { Member, Organization } from 'better-auth/plugins/organization';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import { ORGANIZATION_CONFIG } from '@repo/product-config/src/config/organizations.ts';
import { internal } from '../../convex/_generated/api';
import type { MutationCtx as ConvexMutationCtx } from '../../convex/_generated/server';
import databaseSchema from '../_generated/schema';
import { MutationCtx } from '../_generated/services';
import { authComponent, createAuth } from '../authServer';
import { OrganizationRefusal } from '../errorCodecs';
import { RateLimited } from '../../shared/effect/errors';
import RequireUserImpl from '../middleware/RequireUser.impl';
import { appRateLimiter } from '../rateLimit';
import { CurrentUser } from '../middleware/RequireUser.spec';
import {
	InvitationRow,
	MemberRow,
	OrganizationRow,
	allRows,
	assertOpenOwner,
	callerSession,
	eq,
	findRow,
	hasRole,
	requireOrganizationMember
} from './access';
import { organizationApi } from './authErrors';
import { organizationHooks } from './hooks';
import mutations from './mutations.spec';
import { ensureAccountOrganization } from './provisioning';

type AuthApi = ReturnType<typeof createAuth>['api'];

const refuse = (code: OrganizationRefusal['code']) =>
	Effect.fail(new OrganizationRefusal({ code }));

const admitCaller = Effect.gen(function* () {
	if (!ORGANIZATION_CONFIG.collaboration) return yield* refuse('ORGANIZATIONS_DISABLED');
	const ctx = yield* MutationCtx;
	const session = yield* callerSession(ctx);
	if (Option.exists(session, (row) => Boolean(row.impersonatedBy))) {
		return yield* refuse('IMPERSONATION_NOT_ALLOWED');
	}
	return ctx;
});

const admitMember = (organizationId: string) =>
	Effect.gen(function* () {
		const ctx = yield* admitCaller;
		const { _id: userId } = yield* CurrentUser;
		const member = yield* requireOrganizationMember(ctx, userId, organizationId);
		return { ctx, member };
	});

const callerAuth = (ctx: ConvexMutationCtx) =>
	Effect.promise(() => authComponent.getAuth(createAuth, ctx));

const callBetterAuth = <A>(
	ctx: ConvexMutationCtx,
	call: (api: AuthApi, headers: Headers) => Promise<A>
) =>
	Effect.gen(function* () {
		const { auth, headers } = yield* callerAuth(ctx);
		return yield* organizationApi(() => call(auth.api, headers));
	});

const memberInOrganization = (ctx: ConvexMutationCtx, organizationId: string, memberId: string) =>
	findRow(ctx, 'member', [eq('_id', memberId)], MemberRow).pipe(
		Effect.map(Option.filter((member) => member.organizationId === organizationId))
	);

const removalSubject = (ctx: ConvexMutationCtx, member: MemberRow) =>
	Effect.gen(function* () {
		const { auth } = yield* callerAuth(ctx);
		const context = yield* Effect.promise(() => auth.$context);
		const stored = yield* Effect.promise(() =>
			context.adapter.findOne<Member>({
				model: 'member',
				where: [{ field: 'id', value: member._id }]
			})
		);
		const user = yield* Effect.promise(() => context.internalAdapter.findUserById(member.userId));
		const organization = yield* Effect.promise(() =>
			context.adapter.findOne<Organization>({
				model: 'organization',
				where: [{ field: 'id', value: member.organizationId }]
			})
		);
		if (!stored || !user) return yield* refuse('MEMBER_NOT_FOUND');
		if (!organization) return yield* refuse('ORGANIZATION_NOT_FOUND');
		return { member: stored, user, organization };
	});

const provision = (ctx: ConvexMutationCtx, userIds: Iterable<string>) =>
	Effect.forEach(
		new Set(userIds),
		(userId) => organizationApi(() => ensureAccountOrganization(ctx, userId)),
		{ discard: true }
	);

const organizationName = (ctx: ConvexMutationCtx, organizationId: string) =>
	findRow(ctx, 'organization', [eq('_id', organizationId)], OrganizationRow).pipe(
		Effect.flatMap(
			Option.match({
				onNone: () => refuse('ORGANIZATION_NOT_FOUND'),
				onSome: (organization) => Effect.succeed(organization.name)
			})
		)
	);

export default GroupImpl.make(databaseSchema, mutations).pipe(
	Layer.provide([
		FunctionImpl.make(databaseSchema, mutations, 'acceptInvitation', ({ invitationId }) =>
			Effect.gen(function* () {
				const ctx = yield* admitCaller;
				const { member } = yield* callBetterAuth(ctx, (api, headers) =>
					api.acceptInvitation({ body: { invitationId }, headers })
				);
				yield* assertOpenOwner(ctx, member.organizationId);
				return { organizationId: member.organizationId };
			})
		),
		FunctionImpl.make(databaseSchema, mutations, 'cancelInvitation', ({ invitationId }) =>
			Effect.gen(function* () {
				const ctx = yield* admitCaller;
				const { _id: userId } = yield* CurrentUser;
				const invitation = yield* findRow(
					ctx,
					'invitation',
					[eq('_id', invitationId)],
					InvitationRow
				);
				if (Option.isNone(invitation)) return yield* refuse('INVITATION_NOT_FOUND');
				yield* requireOrganizationMember(ctx, userId, invitation.value.organizationId);
				yield* callBetterAuth(ctx, (api, headers) =>
					api.cancelInvitation({ body: { invitationId }, headers })
				);
				return null;
			})
		),
		FunctionImpl.make(databaseSchema, mutations, 'create', ({ name, slug, logo }) =>
			Effect.gen(function* () {
				const ctx = yield* admitCaller;
				const created = yield* callBetterAuth(ctx, (api, headers) =>
					api.createOrganization({ body: { name, slug, logo }, headers })
				);
				return { organizationId: created.id };
			})
		),
		FunctionImpl.make(
			databaseSchema,
			mutations,
			'invite',
			({ organizationId, email, role, resend }) =>
				Effect.gen(function* () {
					const { ctx } = yield* admitMember(organizationId);
					const inviter = yield* CurrentUser;
					for (const [name, key] of [
						['organizationInvitationSender', inviter._id],
						['organizationInvitationEmail', email.trim().toLowerCase()]
					] as const) {
						const status = yield* Effect.promise(() => appRateLimiter.limit(ctx, name, { key }));
						if (!status.ok) {
							return yield* Effect.fail(new RateLimited({ retryAfter: status.retryAfter }));
						}
					}
					const invitation = yield* callBetterAuth(ctx, (api, headers) =>
						api.createInvitation({ body: { organizationId, email, role, resend }, headers })
					);
					const name = yield* organizationName(ctx, organizationId);
					yield* Effect.promise((): Promise<null> =>
						ctx.runMutation(internal.emails.send.sendOrganizationInvitationEmail, {
							email: invitation.email,
							invitationId: invitation.id,
							organizationName: name,
							inviterName: inviter.name,
							expiresAt: new Date(invitation.expiresAt).getTime()
						})
					);
					return { invitationId: invitation.id };
				})
		),
		FunctionImpl.make(databaseSchema, mutations, 'rejectInvitation', ({ invitationId }) =>
			Effect.gen(function* () {
				const ctx = yield* admitCaller;
				yield* callBetterAuth(ctx, (api, headers) =>
					api.rejectInvitation({ body: { invitationId }, headers })
				);
				return null;
			})
		),
		FunctionImpl.make(databaseSchema, mutations, 'update', ({ organizationId, ...data }) =>
			Effect.gen(function* () {
				const { ctx } = yield* admitMember(organizationId);
				yield* callBetterAuth(ctx, (api, headers) =>
					api.updateOrganization({ body: { organizationId, data }, headers })
				);
				return null;
			})
		),
		FunctionImpl.make(databaseSchema, mutations, 'remove', ({ organizationId }) =>
			Effect.gen(function* () {
				const { ctx } = yield* admitMember(organizationId);
				const members = yield* allRows(
					ctx,
					'member',
					[eq('organizationId', organizationId)],
					MemberRow
				);
				yield* callBetterAuth(ctx, (api, headers) =>
					api.deleteOrganization({ body: { organizationId }, headers })
				);
				yield* provision(
					ctx,
					members.map((member) => member.userId)
				);
				return null;
			})
		),
		FunctionImpl.make(databaseSchema, mutations, 'setActive', ({ organizationId }) =>
			Effect.gen(function* () {
				const ctx =
					organizationId === null ? yield* admitCaller : (yield* admitMember(organizationId)).ctx;
				yield* callBetterAuth(ctx, (api, headers) =>
					api.setActiveOrganization({ body: { organizationId }, headers })
				);
				return null;
			})
		),
		FunctionImpl.make(databaseSchema, mutations, 'removeMember', ({ organizationId, memberId }) =>
			Effect.gen(function* () {
				const { ctx } = yield* admitMember(organizationId);
				const target = yield* memberInOrganization(ctx, organizationId, memberId);
				if (Option.isNone(target)) return yield* refuse('MEMBER_NOT_FOUND');
				yield* callBetterAuth(ctx, (api, headers) =>
					api.removeMember({ body: { memberIdOrEmail: target.value._id, organizationId }, headers })
				);
				if (hasRole(target.value, ['owner'])) yield* assertOpenOwner(ctx, organizationId);
				yield* provision(ctx, [target.value.userId]);
				return null;
			})
		),
		FunctionImpl.make(databaseSchema, mutations, 'leave', ({ organizationId }) =>
			Effect.gen(function* () {
				const { ctx, member } = yield* admitMember(organizationId);
				const subject = yield* removalSubject(ctx, member);
				const { beforeRemoveMember, afterRemoveMember } = organizationHooks(ctx);
				if (beforeRemoveMember) yield* organizationApi(async () => beforeRemoveMember(subject));
				yield* callBetterAuth(ctx, (api, headers) =>
					api.leaveOrganization({ body: { organizationId }, headers })
				);
				if (afterRemoveMember) yield* organizationApi(async () => afterRemoveMember(subject));
				if (hasRole(member, ['owner'])) yield* assertOpenOwner(ctx, organizationId);
				yield* provision(ctx, [member.userId]);
				return null;
			})
		),
		FunctionImpl.make(
			databaseSchema,
			mutations,
			'updateMemberRole',
			({ organizationId, memberId, role }) =>
				Effect.gen(function* () {
					const { ctx } = yield* admitMember(organizationId);
					const target = yield* memberInOrganization(ctx, organizationId, memberId);
					if (Option.isNone(target)) return yield* refuse('MEMBER_NOT_FOUND');
					yield* callBetterAuth(ctx, (api, headers) =>
						api.updateMemberRole({ body: { organizationId, memberId, role }, headers })
					);
					if (hasRole(target.value, ['owner'])) yield* assertOpenOwner(ctx, organizationId);
					return null;
				})
		)
	]),
	Layer.provide(RequireUserImpl),
	GroupImpl.finalize
);
