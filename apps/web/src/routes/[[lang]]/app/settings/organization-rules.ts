import type { FunctionReturnType } from 'convex/server';
import type { api } from '@repo/backend/convex/_generated/api.js';
import { ORGANIZATION_ROLES, type OrganizationRole } from '#lib/organizations/roles.js';

export type OrganizationDetail = FunctionReturnType<typeof api.organizations.queries.current>;
export type OrganizationMember = OrganizationDetail['members'][number];
export type OrganizationInvitation = OrganizationDetail['invitations'][number];
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const GRANTABLE: Record<string, readonly OrganizationRole[]> = {
	owner: ORGANIZATION_ROLES,
	admin: ['member', 'admin']
};

export const grantableRoles = (callerRole: string): readonly OrganizationRole[] =>
	GRANTABLE[callerRole] ?? [];

const grants = (callerRole: string, role: string | null) =>
	role !== null && grantableRoles(callerRole).some((grantable) => grantable === role);

export const isManager = (callerRole: string) => grantableRoles(callerRole).length > 0;

export const managesMember = (detail: OrganizationDetail, target: OrganizationMember) =>
	target.id !== detail.memberId && grants(detail.role, target.role);

export type ExpiryText =
	| { key: 'settings.organization.invitations.expires_hours'; count: number }
	| { key: 'settings.organization.invitations.expires_minutes'; count: number }
	| { key: 'settings.organization.invitations.expired' };

export function expiryText(expiresAt: number, now: number): ExpiryText {
	const remaining = expiresAt - now;
	if (remaining <= 0) return { key: 'settings.organization.invitations.expired' };
	if (remaining >= HOUR) {
		return {
			key: 'settings.organization.invitations.expires_hours',
			count: Math.floor(remaining / HOUR)
		};
	}
	return {
		key: 'settings.organization.invitations.expires_minutes',
		count: Math.max(1, Math.floor(remaining / MINUTE))
	};
}

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

export const inviteAddresses = (input: string) => [
	...new Set(
		input
			.split(/[\s,]+/)
			.map(normalizeEmail)
			.filter(Boolean)
	)
];

export type InvitationAction = 'resend' | 'invite_again';

export function invitationAction(
	detail: OrganizationDetail,
	invitation: OrganizationInvitation,
	now: number
): InvitationAction | null {
	if (!grants(detail.role, invitation.role)) {
		return null;
	}
	if (invitation.expiresAt > now) return 'resend';
	const address = normalizeEmail(invitation.email);
	const livePeer = detail.invitations.some(
		(other) =>
			other.id !== invitation.id && other.expiresAt > now && normalizeEmail(other.email) === address
	);
	return livePeer ? null : 'invite_again';
}

export function leaveBlocked(detail: OrganizationDetail) {
	if (detail.role !== 'owner') return false;
	const others = detail.members.filter((member) => member.id !== detail.memberId);
	return others.length > 0 && !others.some((member) => member.role === 'owner' && !member.closed);
}
