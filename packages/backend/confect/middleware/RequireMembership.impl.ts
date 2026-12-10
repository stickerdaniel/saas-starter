import { MiddlewareImpl } from '@confect/server';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import databaseSchema from '../_generated/schema';
import { MutationCtx, QueryCtx } from '../_generated/services';
import { OrganizationRefusal } from '../errorCodecs';
import { activeMembership, type ComponentReader } from '../organizations/access';
import { startMembership } from '../organizations/activeOrganization';
import { organizationStartPreference } from '../organizations/startPreference';
import RequireMembership, { CurrentOrganization } from './RequireMembership.spec';
import { CurrentUser } from './RequireUser.spec';

const currentOrganization = (ctx: ComponentReader) =>
	Effect.gen(function* () {
		const { _id: userId } = yield* CurrentUser;
		const active = yield* activeMembership(ctx, userId);
		const member = Option.isSome(active)
			? active.value
			: yield* Effect.promise(() => startMembership(ctx, userId, organizationStartPreference));
		if (!member) {
			return yield* Effect.fail(
				new OrganizationRefusal({ code: 'ORGANIZATION_MEMBERSHIP_REQUIRED' })
			);
		}
		return { organizationId: member.organizationId, role: member.role, member };
	});

export default MiddlewareImpl.makeByFunctionType(databaseSchema, RequireMembership, {
	query: (effect) =>
		Effect.provideServiceEffect(effect, CurrentOrganization, QueryCtx.use(currentOrganization)),
	mutation: (effect) =>
		Effect.provideServiceEffect(effect, CurrentOrganization, MutationCtx.use(currentOrganization))
});
