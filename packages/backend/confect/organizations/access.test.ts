// @vitest-environment node
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../convex/_generated/api';
import {
	PASSWORD,
	SITE_URL,
	closeAccount,
	createUser,
	stubAuthEnv
} from '../account/lifecycle.fixtures';
import { activeMembership, assertOpenOwner, requireOrganizationMember } from './access';
import {
	addMember,
	createOrganization,
	harness,
	memberRows,
	sessionRows,
	signedIn,
	type Harness
} from './organizations.fixtures';
import type { OrganizationRole } from './schemas';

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
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

const refusalCode = <A, R>(effect: Effect.Effect<A, { readonly code: string }, R>) =>
	effect.pipe(
		Effect.map(() => 'admitted'),
		Effect.catch((error) => Effect.succeed(error.code))
	);

const membership = (
	t: Harness,
	userId: string,
	organizationId: string,
	roles?: readonly OrganizationRole[]
) =>
	t.run((ctx) =>
		Effect.runPromise(refusalCode(requireOrganizationMember(ctx, userId, organizationId, roles)))
	);

const openOwner = (t: Harness, organizationId: string) =>
	t.run((ctx) => Effect.runPromise(refusalCode(assertOpenOwner(ctx, organizationId))));

const activeOrganization = (caller: Awaited<ReturnType<typeof signedIn>>) =>
	caller.caller.run((ctx) =>
		Effect.runPromise(
			activeMembership(ctx, caller.id).pipe(
				Effect.map(Option.match({ onNone: () => null, onSome: (row) => row.organizationId }))
			)
		)
	);

describe('requireOrganizationMember', () => {
	it('admits a member with an allowed role and refuses other roles and non-members', async () => {
		const t = harness();
		const owner = await signedIn(t);
		const organizationId = await createOrganization(owner);
		const member = await signedIn(t);
		const stranger = await signedIn(t);
		await addMember(t, organizationId, member.id, 'member');

		expect(
			await Promise.all([
				membership(t, owner.id, organizationId, ['owner', 'admin']),
				membership(t, member.id, organizationId),
				membership(t, member.id, organizationId, ['owner', 'admin']),
				membership(t, stranger.id, organizationId)
			])
		).toEqual([
			'admitted',
			'admitted',
			'ORGANIZATION_ROLE_REQUIRED',
			'USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION'
		]);
	});
});

describe('activeMembership', () => {
	it('returns none for a session without an active organization', async () => {
		const t = harness();
		const organizationId = await createOrganization(await signedIn(t));
		const member = await signedIn(t);
		await addMember(t, organizationId, member.id, 'member');

		expect((await sessionRows(t, member.id))[0]?.activeOrganizationId ?? null).toBeNull();
		expect(await activeOrganization(member)).toBeNull();
	});

	it('returns none for a session that still names an organization after removal', async () => {
		const t = harness();
		const owner = await signedIn(t);
		const organizationId = await createOrganization(owner);
		const member = await signedIn(t);
		const memberId = await addMember(t, organizationId, member.id, 'member');
		await member.caller.mutation(api.organizations.mutations.setActive, { organizationId });
		expect(await activeOrganization(member)).toBe(organizationId);

		await owner.caller.mutation(api.organizations.mutations.removeMember, {
			organizationId,
			memberId
		});

		expect((await sessionRows(t, member.id))[0]?.activeOrganizationId).toBe(organizationId);
		expect(await activeOrganization(member)).toBeNull();
		expect(
			(await member.caller.query(api.organizations.queries.overview, {})).activeOrganizationId
		).toBeNull();
	});

	it('returns none for a session that still names a deleted organization', async () => {
		const t = harness();
		const owner = await signedIn(t);
		const organizationId = await createOrganization(owner);
		const member = await signedIn(t);
		await addMember(t, organizationId, member.id, 'member');
		await member.caller.mutation(api.organizations.mutations.setActive, { organizationId });

		await owner.caller.mutation(api.organizations.mutations.remove, { organizationId });

		expect((await sessionRows(t, member.id))[0]?.activeOrganizationId).toBe(organizationId);
		expect(await activeOrganization(member)).toBeNull();
	});
});

describe('new session', { timeout: 60_000 }, () => {
	const signIn = async (t: Harness, email: string) => {
		const response = await t.fetch('/api/auth/sign-in/email', {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: SITE_URL },
			body: JSON.stringify({ email, password: PASSWORD })
		});
		expect(response.status).toBe(200);
	};

	it('starts in the earliest team and leaves a memberless session unset', async () => {
		const t = harness();
		const later = await createOrganization(await signedIn(t));
		const earliest = await createOrganization(await signedIn(t));
		const user = await createUser(t, { password: PASSWORD });
		const loner = await createUser(t, { password: PASSWORD });
		await addMember(t, earliest, user.id, 'member');
		await addMember(t, later, user.id, 'admin');

		await signIn(t, user.email);
		await signIn(t, loner.email);

		expect((await sessionRows(t, user.id)).map((row) => row.activeOrganizationId)).toEqual([
			earliest
		]);
		expect((await sessionRows(t, loner.id)).map((row) => row.activeOrganizationId ?? null)).toEqual(
			[null]
		);
	});
});

describe('assertOpenOwner', () => {
	it('refuses an organization whose only owner is closed once another member joins', async () => {
		const t = harness();
		const owner = await signedIn(t);
		const organizationId = await createOrganization(owner);
		await closeAccount(t, owner.id);
		expect(await openOwner(t, organizationId)).toBe('admitted');

		const member = await createUser(t);
		await addMember(t, organizationId, member.id, 'member');

		expect(await memberRows(t, organizationId)).toHaveLength(2);
		expect(await openOwner(t, organizationId)).toBe('OPEN_OWNER_REQUIRED');
	});
});
