// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { components } from '../../convex/_generated/api';
import { stubAuthEnv } from '../account/lifecycle.fixtures';
import { deleteTestUser } from '../tests';
import type { OrganizationHooks } from './hooks';
import {
	addMember,
	createOrganization,
	harness,
	memberRows,
	signedIn,
	type Harness
} from './organizations.fixtures';

const hooks = vi.hoisted((): { current: OrganizationHooks } => ({ current: {} }));

vi.mock('./hooks', () => ({ organizationHooks: () => hooks.current }));

vi.mock('@repo/product-config/src/config/organizations.ts', () => ({
	ORGANIZATION_CONFIG: { collaboration: true, organizationLimit: 10, membershipLimit: 100 }
}));

beforeEach(() => {
	stubAuthEnv();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
	hooks.current = {};
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

const invite = (
	t: Harness,
	organizationId: string,
	inviterId: string,
	status: 'pending' | 'accepted'
) =>
	t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'invitation',
			data: {
				organizationId,
				inviterId,
				status,
				email: `${crypto.randomUUID()}@deletion.test`,
				role: 'member',
				expiresAt: Date.now() + 60_000,
				createdAt: Date.now()
			}
		}
	}) as Promise<{ _id: string }>;

const ids = async (
	t: Harness,
	model: 'organization' | 'invitation',
	where: { field: string; value: string }
) =>
	(
		await t.query(components.betterAuth.adapter.findMany, {
			model,
			where: [{ ...where, operator: 'eq' }],
			paginationOpts: { cursor: null, numItems: 100 }
		})
	).page.map((row: { _id: string }) => row._id);

describe('deleting a user with organizations', () => {
	it('removes memberships, sent pending invitations and memberless organizations', async () => {
		const t = harness();
		const user = await signedIn(t);
		const owner = await signedIn(t);
		const teammate = await signedIn(t);
		const solo = await createOrganization(user);
		const shared = await createOrganization(user);
		await addMember(t, shared, teammate.id, 'owner');
		const foreign = await createOrganization(owner);
		await addMember(t, foreign, user.id, 'member');
		const soloInvitation = await invite(t, solo, user.id, 'accepted');
		const sentPending = await invite(t, shared, user.id, 'pending');
		const sentAccepted = await invite(t, shared, user.id, 'accepted');
		const foreignPending = await invite(t, foreign, owner.id, 'pending');
		const deleted: Array<{ organizationId: string; slug: string; userId: string }> = [];
		hooks.current = {
			afterDeleteOrganization: async ({ organization, user: actor }) =>
				void deleted.push({
					organizationId: organization.id,
					slug: organization.slug,
					userId: actor.id
				})
		};

		const result = await t.run((ctx) => deleteTestUser(ctx, { email: user.email, secret: '' }));

		expect(result).toMatchObject({ success: true });
		expect(deleted).toEqual([{ organizationId: solo, slug: expect.any(String), userId: user.id }]);
		expect(await ids(t, 'organization', { field: '_id', value: solo })).toEqual([]);
		expect(await ids(t, 'organization', { field: '_id', value: shared })).toEqual([shared]);
		expect(await ids(t, 'organization', { field: '_id', value: foreign })).toEqual([foreign]);
		expect(await memberRows(t, solo)).toEqual([]);
		expect(await memberRows(t, shared)).toEqual([
			expect.objectContaining({ userId: teammate.id, role: 'owner' })
		]);
		expect(await memberRows(t, foreign)).toEqual([
			expect.objectContaining({ userId: owner.id, role: 'owner' })
		]);
		expect(await ids(t, 'invitation', { field: '_id', value: soloInvitation._id })).toEqual([]);
		expect(await ids(t, 'invitation', { field: '_id', value: sentPending._id })).toEqual([]);
		expect(await ids(t, 'invitation', { field: 'inviterId', value: user.id })).toEqual([
			sentAccepted._id
		]);
		expect(await ids(t, 'invitation', { field: 'inviterId', value: owner.id })).toEqual([
			foreignPending._id
		]);
	});
});
