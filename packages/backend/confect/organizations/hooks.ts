import type { GenericCtx } from '@convex-dev/better-auth';
import type { OrganizationOptions } from 'better-auth/plugins/organization';
import type { DataModel } from '../../convex/_generated/dataModel';

export type OrganizationHooks = NonNullable<OrganizationOptions['organizationHooks']>;

export const organizationHooks = (_ctx: GenericCtx<DataModel>): OrganizationHooks => ({});
