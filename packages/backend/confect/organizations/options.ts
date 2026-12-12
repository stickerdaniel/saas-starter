import type { GenericCtx } from '@convex-dev/better-auth';
import type { OrganizationOptions } from 'better-auth/plugins/organization';
import { ORGANIZATION_CONFIG } from '@repo/product-config/src/config/organizations.ts';
import type { DataModel } from '../../convex/_generated/dataModel';
import { organizationHooks } from './hooks';

export const organizationOptions = (ctx: GenericCtx<DataModel>) =>
	({
		organizationLimit: ORGANIZATION_CONFIG.organizationLimit,
		membershipLimit: ORGANIZATION_CONFIG.membershipLimit,
		organizationHooks: organizationHooks(ctx)
	}) satisfies OrganizationOptions;
