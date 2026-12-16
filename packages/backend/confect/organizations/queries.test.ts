// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components } from '../../convex/_generated/api';
import { HOUR, closeAccount, stubAuthEnv } from '../account/lifecycle.fixtures';
import {
	addMember,
	createOrganization,
	harness,
	refusal,
	sessionRows,
	signedIn,
	type Harness
} from './organizations.fixtures';

const config = vi.hoisted(() => ({
	collaboration: true,
	organizationLimit: 10,
	membershipLimit: 100
}));

vi.mock('@repo/product-config/src/config/organizations.ts', () => ({
	ORGANIZATION_CONFIG: config
}));

beforeEach(() => {
	stubAuthEnv();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
	config.collaboration = true;
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

const queries = api.organizations.queries;

const invite = (t: Harness, organizationId: string, inviterId: string, email: string) =>
	t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'invitation',
			data: {
				organizationId,
				email,
				role: 'member',
				status: 'pending',
				expiresAt: Date.now() + 48 * HOUR,
				createdAt: Date.now(),
				inviterId
			}
		}
	});

async function organizationWithPeople(t: Harness) {
	const owner = await signedIn(t);
	const organizationId = await createOrganization(owner);
	const member = await signedIn(t);
	const closed = await signedIn(t);
	await addMember(t, organizationId, member.id, 'member');
	await addMember(t, organizationId, closed.id, 'admin');
	await closeAccount(t, closed.id);
	await invite(t, organizationId, owner.id, 'invited@closure.test');
	return { organizationId, owner, member, closed };
}

describe('organization queries', () => {
	it('lists the caller organizations with role and the active one', async () => {
		const t = harness();
		const owner = await signedIn(t);
		const first = await createOrganization(owner);
		const second = await createOrganization(owner);
		const member = await signedIn(t);
		await addMember(t, first, member.id, 'member');

		const ownerView = await owner.caller.query(queries.overview, {});
		const memberView = await member.caller.query(queries.overview, {});

		expect(ownerView.organizations.map(({ id, role }) => [id, role])).toEqual([
			[first, 'owner'],
			[second, 'owner']
		]);
		expect(ownerView.activeOrganizationId).toBe(second);
		expect(memberView.organizations.map(({ id, role }) => [id, role])).toEqual([[first, 'member']]);
		expect(memberView.activeOrganizationId).toBeNull();
	});

	it('shows member emails and pending invitations to an owner', async () => {
		const t = harness();
		const { organizationId, owner, member, closed } = await organizationWithPeople(t);

		const view = await owner.caller.query(queries.detail, { organizationId });

		expect(view.role).toBe('owner');
		expect(
			view.members.map(({ userId, email, role, closed }) => [userId, email, role, closed])
		).toEqual([
			[owner.id, owner.email, 'owner', false],
			[member.id, member.email, 'member', false],
			[closed.id, closed.email, 'admin', true]
		]);
		expect(view.invitations.map(({ email }) => email)).toEqual(['invited@closure.test']);
	});

	it('hides member emails and invitations from a plain member', async () => {
		const t = harness();
		const { organizationId, member } = await organizationWithPeople(t);

		const view = await member.caller.query(queries.detail, { organizationId });

		expect(view.role).toBe('member');
		expect(view.members.map(({ email }) => email)).toEqual([null, null, null]);
		expect(view.members.map(({ closed }) => closed)).toEqual([false, false, true]);
		expect(view.invitations).toEqual([]);
	});

	it('refuses the detail of an organization to a non-member', async () => {
		const t = harness();
		const { organizationId } = await organizationWithPeople(t);
		const stranger = await signedIn(t);

		expect(await refusal(stranger.caller.query(queries.detail, { organizationId }))).toEqual({
			code: 'USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION'
		});
	});

	it('shows the detail of the active organization as current', async () => {
		const t = harness();
		const { organizationId: start, member } = await organizationWithPeople(t);
		const organizationId = await createOrganization(member);
		await member.caller.mutation(api.organizations.mutations.setActive, { organizationId });

		const current = await member.caller.query(queries.current, {});
		expect(current).toEqual(await member.caller.query(queries.detail, { organizationId }));
		expect(current.organization.id).not.toBe(start);
	});

	it('falls back to the start organization after removal and leaves the session alone', async () => {
		const t = harness();
		const { organizationId, owner, member } = await organizationWithPeople(t);
		const start = await createOrganization(member);
		await member.caller.mutation(api.organizations.mutations.setActive, { organizationId });
		const memberId = (await member.caller.query(queries.current, {})).memberId;

		await owner.caller.mutation(api.organizations.mutations.removeMember, {
			organizationId,
			memberId
		});

		const current = await member.caller.query(queries.current, {});
		expect(current.organization.id).toBe(start);
		expect(current.role).toBe('owner');
		expect((await sessionRows(t, member.id))[0]?.activeOrganizationId).toBe(organizationId);
	});

	it('refuses current while collaboration is off', async () => {
		const t = harness();
		const owner = await signedIn(t);
		await createOrganization(owner);
		config.collaboration = false;

		expect(await refusal(owner.caller.query(queries.current, {}))).toEqual({
			code: 'ORGANIZATIONS_DISABLED'
		});
	});
});
