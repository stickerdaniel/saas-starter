// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components } from '../../convex/_generated/api';
import { PASSWORD, SITE_URL, createUser, stubAuthEnv } from '../account/lifecycle.fixtures';
import { resend } from '../emails/resend';
import {
	addMember,
	harness,
	memberRows,
	refusal,
	signedIn,
	type Harness,
	type SignedIn
} from './organizations.fixtures';
import { allocateSlug, ensureAccountOrganization } from './provisioning';

const hooks = vi.hoisted(() => ({
	created: [] as Array<{ organizationId: string; userId: string; role: string }>,
	fail: false
}));

vi.mock('@repo/product-config/src/config/organizations.ts', () => ({
	ORGANIZATION_CONFIG: { collaboration: true, organizationLimit: 10, membershipLimit: 100 }
}));
vi.mock('./hooks', () => ({
	organizationHooks: () => ({
		afterCreateOrganization: async ({
			organization,
			member
		}: {
			organization: { id: string };
			member: { userId: string; role: string };
		}) => {
			if (hooks.fail) throw new Error('afterCreateOrganization failed');
			hooks.created.push({
				organizationId: organization.id,
				userId: member.userId,
				role: member.role
			});
		}
	})
}));

beforeEach(() => {
	stubAuthEnv();
	vi.stubEnv('RESEND_API_KEY', 're_test');
	vi.stubEnv('AUTH_EMAIL', 'team@example.com');
	vi.stubEnv('EMAIL_ASSET_URL', 'https://assets.example.com');
	vi.spyOn(resend, 'sendEmail').mockResolvedValue('email-id' as never);
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'log').mockImplementation(() => {});
	hooks.created = [];
	hooks.fail = false;
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

const mutations = api.organizations.mutations;

type Model = 'user' | 'organization' | 'member';

const rows = async (t: Harness, model: Model, field?: string, value?: string) =>
	(
		await t.query(components.betterAuth.adapter.findMany, {
			model,
			where: field && value ? [{ field, operator: 'eq', value }] : [],
			paginationOpts: { cursor: null, numItems: 1000 }
		})
	).page as Array<{ _id: string; slug?: string; organizationId?: string; role?: string }>;

const counts = async (t: Harness) => ({
	users: (await rows(t, 'user')).length,
	organizations: (await rows(t, 'organization')).length,
	members: (await rows(t, 'member')).length
});

const slugsOf = async (t: Harness, userId: string) => {
	const organizations = await rows(t, 'organization');
	return (await rows(t, 'member', 'userId', userId)).map(
		(member) => organizations.find((row) => row._id === member.organizationId)?.slug
	);
};

const post = (body: unknown) => ({
	method: 'POST',
	headers: { 'content-type': 'application/json', origin: SITE_URL },
	body: JSON.stringify(body)
});

const provision = (t: Harness, userId: string) =>
	t.run((ctx) => ensureAccountOrganization(ctx, userId));

async function provisioned(t: Harness) {
	const user = await signedIn(t);
	const organizationId = await provision(t, user.id);
	if (!organizationId) throw new Error('provisioning created no organization');
	return { ...user, organizationId };
}

async function coOwned(t: Harness) {
	const first = await provisioned(t);
	const second = await provisioned(t);
	await addMember(t, first.organizationId, second.id, 'owner');
	hooks.created = [];
	return { first, second };
}

const replacementOf = async (t: Harness, user: SignedIn) => {
	expect(await slugsOf(t, user.id)).toEqual([`u-${user.id}-2`]);
	expect(hooks.created).toEqual([
		{ organizationId: expect.any(String), userId: user.id, role: 'owner' }
	]);
};

describe('account creation', () => {
	it('gives a new account one organization it owns', async () => {
		const t = harness();
		const response = await t.fetch(
			'/api/auth/sign-up/email',
			post({ email: 'ada@example.com', password: PASSWORD, name: 'Ada' })
		);
		expect(response.status).toBe(200);
		const [user] = await rows(t, 'user');
		const [organization] = await rows(t, 'organization');
		expect(await counts(t)).toEqual({ users: 1, organizations: 1, members: 1 });
		expect(organization).toMatchObject({ name: 'Ada', slug: `u-${user._id}` });
		expect(await rows(t, 'member', 'userId', user._id)).toEqual([
			expect.objectContaining({ organizationId: organization._id, role: 'owner' })
		]);
		expect(hooks.created).toEqual([
			{ organizationId: organization._id, userId: user._id, role: 'owner' }
		]);
	});

	it('leaves no account, organization or member when the creation hook throws', async () => {
		const t = harness();
		hooks.fail = true;
		const response = await t.fetch(
			'/api/auth/sign-up/email',
			post({ email: 'ada@example.com', password: PASSWORD, name: 'Ada' })
		);
		expect(response.status).toBeGreaterThanOrEqual(400);
		expect(await counts(t)).toEqual({ users: 0, organizations: 0, members: 0 });
	});

	it('gives a visitor no organization', async () => {
		const t = harness();
		const response = await t.fetch('/api/auth/sign-in/anonymous', post({}));
		expect(response.status).toBe(200);
		expect(await counts(t)).toEqual({ users: 1, organizations: 0, members: 0 });
		expect(hooks.created).toEqual([]);
	});
});

describe('ensureAccountOrganization', () => {
	it('writes nothing for an account that is already a member', async () => {
		const t = harness();
		const user = await provisioned(t);
		const before = await counts(t);
		expect(await provision(t, user.id)).toBeNull();
		expect(await counts(t)).toEqual(before);
		expect(hooks.created).toHaveLength(1);
	});

	it('names the organization after the email when the account has no name', async () => {
		const t = harness();
		const user = await createUser(t, { email: 'grace@example.com' });
		await t.mutation(components.betterAuth.adapter.updateOne, {
			input: {
				model: 'user',
				where: [{ field: '_id', operator: 'eq', value: user.id }],
				update: { name: ' ' }
			}
		});
		await provision(t, user.id);
		expect((await rows(t, 'organization'))[0]).toMatchObject({ name: 'grace' });
	});

	it('skips slugs that public create already took', async () => {
		const t = harness();
		const owner = await provisioned(t);
		const target = await signedIn(t);
		for (const slug of [`u-${target.id}`, `u-${target.id}-2`]) {
			await owner.caller.mutation(mutations.create, { name: 'Taken', slug });
		}
		expect(await t.run((ctx) => allocateSlug(ctx, target.id))).toBe(`u-${target.id}-3`);
		await provision(t, target.id);
		expect(await slugsOf(t, target.id)).toEqual([`u-${target.id}-3`]);
	});
});

describe('membership removal', () => {
	it('gives an owner who leaves a co-owned organization a new one', async () => {
		const t = harness();
		const { first, second } = await coOwned(t);
		await first.caller.mutation(mutations.leave, { organizationId: first.organizationId });
		await replacementOf(t, first);
		expect((await memberRows(t, first.organizationId)).map((row) => row.userId)).toEqual([
			second.id
		]);
	});

	it('gives a removed owner a new organization', async () => {
		const t = harness();
		const { first, second } = await coOwned(t);
		const memberId = (await memberRows(t, first.organizationId)).find(
			(row) => row.userId === first.id
		)?._id;
		await second.caller.mutation(mutations.removeMember, {
			organizationId: first.organizationId,
			memberId: memberId ?? ''
		});
		await replacementOf(t, first);
	});

	it('gives the owner of a deleted singleton organization a new one', async () => {
		const t = harness();
		const owner = await provisioned(t);
		hooks.created = [];
		await owner.caller.mutation(mutations.remove, { organizationId: owner.organizationId });
		expect(await slugsOf(t, owner.id)).toEqual([`u-${owner.id}`]);
		expect(hooks.created).toHaveLength(1);
		expect(hooks.created[0]?.organizationId).not.toBe(owner.organizationId);
	});

	it('gives only former members without another membership a new organization', async () => {
		const t = harness();
		const { first, second } = await coOwned(t);
		const third = await signedIn(t);
		await addMember(t, first.organizationId, third.id, 'member');
		await first.caller.mutation(mutations.remove, { organizationId: first.organizationId });
		expect(await slugsOf(t, second.id)).toEqual([`u-${second.id}`]);
		expect(hooks.created.map((created) => created.userId).sort()).toEqual(
			[first.id, third.id].sort()
		);
	});

	it('rolls the removal back when provisioning fails', async () => {
		const t = harness();
		const { first } = await coOwned(t);
		hooks.fail = true;
		const result = await refusal(
			first.caller.mutation(mutations.leave, { organizationId: first.organizationId })
		);
		expect(String(result)).toContain('afterCreateOrganization failed');
		expect(await memberRows(t, first.organizationId)).toHaveLength(2);
		expect(await slugsOf(t, first.id)).toEqual([`u-${first.id}`]);
	});
});
