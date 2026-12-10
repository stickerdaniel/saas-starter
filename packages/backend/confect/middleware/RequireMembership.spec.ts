import { MiddlewareSpec } from '@confect/core';
import * as Context from 'effect/Context';
import { OrganizationRefusalCodec } from '../errorCodecs';
import type { MemberRow } from '../organizations/access';
import type { CurrentUser } from './RequireUser.spec';

export class CurrentOrganization extends Context.Service<
	CurrentOrganization,
	{ readonly organizationId: string; readonly role: string; readonly member: MemberRow }
>()('confect/middleware/RequireMembership.spec/CurrentOrganization') {}

export default class RequireMembership extends MiddlewareSpec.MiddlewareSpec<
	RequireMembership,
	{ provides: CurrentOrganization; requires: CurrentUser }
>()('RequireMembership', {
	error: () => OrganizationRefusalCodec,
	functionTypes: { query: true, mutation: true, action: false }
}) {}
