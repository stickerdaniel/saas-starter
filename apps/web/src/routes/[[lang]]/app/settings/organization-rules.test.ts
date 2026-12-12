import { describe, expect, it } from 'vitest';
import {
	expiryText,
	grantableRoles,
	inviteAddresses,
	invitationAction,
	leaveBlocked,
	managesMember,
	type OrganizationDetail
} from './organization-rules';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.UTC(2026, 11, 11, 12);

const member = (id: string, role: string, closed = false) => ({
	id,
	userId: `user-${id}`,
	name: id,
	image: null,
	email: null,
	role,
	closed,
	createdAt: 0
});

const invitation = (id: string, email: string, role: string | null, expiresAt: number) => ({
	id,
	email,
	role,
	expiresAt,
	inviterId: 'user-me'
});

const detail = (
	role: string,
	members = [member('me', role)],
	invitations: OrganizationDetail['invitations'] = []
): OrganizationDetail => ({
	organization: { id: 'org', name: 'Northwind', slug: 'northwind', logo: null, createdAt: 0 },
	memberId: 'me',
	role,
	members,
	invitations
});

describe('grantableRoles', () => {
	it('gives an owner every role, an admin member and admin, and a member none', () => {
		expect(grantableRoles('owner')).toEqual(['member', 'admin', 'owner']);
		expect(grantableRoles('admin')).toEqual(['member', 'admin']);
		expect(grantableRoles('member')).toEqual([]);
	});
});

describe('expiryText', () => {
	it.each([
		[48 * HOUR, { key: 'settings.organization.invitations.expires_hours', count: 48 }],
		[HOUR, { key: 'settings.organization.invitations.expires_hours', count: 1 }],
		[HOUR - 1, { key: 'settings.organization.invitations.expires_minutes', count: 59 }],
		[MINUTE, { key: 'settings.organization.invitations.expires_minutes', count: 1 }],
		[MINUTE - 1, { key: 'settings.organization.invitations.expires_minutes', count: 1 }],
		[0, { key: 'settings.organization.invitations.expired' }],
		[-MINUTE, { key: 'settings.organization.invitations.expired' }]
	])('shows %i ms of validity as %o', (remaining, expected) => {
		expect(expiryText(NOW + remaining, NOW)).toEqual(expected);
	});
});

describe('inviteAddresses', () => {
	it('splits on commas and whitespace, lowercases and drops duplicates in order', () => {
		expect(inviteAddresses(' a@x.test, B@x.test\nb@x.test  c@x.test,,')).toEqual([
			'a@x.test',
			'b@x.test',
			'c@x.test'
		]);
	});
});

describe('managesMember', () => {
	const team = [member('me', 'owner'), member('owner2', 'owner'), member('admin', 'admin')];

	it('lets an owner manage every other row and never the own row', () => {
		const view = detail('owner', team);
		expect(team.map((row) => managesMember(view, row))).toEqual([false, true, true]);
	});

	it('lets an admin manage members and admins but not owners', () => {
		const view = detail('admin', [
			member('me', 'admin'),
			member('o', 'owner'),
			member('m', 'member')
		]);
		expect(view.members.map((row) => managesMember(view, row))).toEqual([false, false, true]);
	});
});

describe('invitationAction', () => {
	it('offers Resend on a live row only for a grantable role', () => {
		const live = invitation('i1', 'a@x.test', 'owner', NOW + HOUR);
		expect(invitationAction(detail('owner', undefined, [live]), live, NOW)).toBe('resend');
		expect(invitationAction(detail('admin', undefined, [live]), live, NOW)).toBeNull();
	});

	it('offers Invite again on an expired row without a live row for the address', () => {
		const expired = invitation('i1', 'a@x.test', 'member', NOW - 1);
		expect(invitationAction(detail('admin', undefined, [expired]), expired, NOW)).toBe(
			'invite_again'
		);
	});

	it('offers nothing on an expired row next to a live row for the same address', () => {
		const expired = invitation('i1', 'A@x.test ', 'member', NOW - 1);
		const live = invitation('i2', 'a@x.test', 'admin', NOW + HOUR);
		expect(invitationAction(detail('owner', undefined, [expired, live]), expired, NOW)).toBeNull();
	});
});

describe('leaveBlocked', () => {
	it('blocks an owner whose other members include no open owner', () => {
		expect(leaveBlocked(detail('owner', [member('me', 'owner'), member('m', 'member')]))).toBe(
			true
		);
		expect(leaveBlocked(detail('owner', [member('me', 'owner'), member('o', 'owner', true)]))).toBe(
			true
		);
	});

	it('lets an owner leave next to another open owner, and any member leave', () => {
		expect(leaveBlocked(detail('owner', [member('me', 'owner'), member('o', 'owner')]))).toBe(
			false
		);
		expect(leaveBlocked(detail('member', [member('me', 'member'), member('o', 'owner')]))).toBe(
			false
		);
	});
});
