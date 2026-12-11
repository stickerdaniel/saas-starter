import type { FunctionArgs } from 'convex/server';
import type { api } from '@repo/backend/convex/_generated/api.js';

export type OrganizationRole = FunctionArgs<typeof api.organizations.mutations.invite>['role'];

export const ORGANIZATION_ROLES = [
	'member',
	'admin',
	'owner'
] as const satisfies readonly OrganizationRole[];

export const isRole = (value: string | null | undefined): value is OrganizationRole =>
	ORGANIZATION_ROLES.some((role) => role === value);
