import * as Schema from 'effect/Schema';

export const OrganizationRole = Schema.Literals(['owner', 'admin', 'member']);
export type OrganizationRole = typeof OrganizationRole.Type;
