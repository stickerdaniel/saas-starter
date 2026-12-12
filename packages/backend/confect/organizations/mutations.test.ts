// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components } from '../../convex/_generated/api';
import { closeAccount, stubAuthEnv } from '../account/lifecycle.fixtures';
import type { OrganizationHooks } from './hooks';
import {
	addMember,
	createOrganization,
	harness,
	memberRows,
	refusal,
	refusals,
	sessionRows,
	signedIn,
	type Harness,
	type SignedIn
} from './organizations.fixtures';

const config = vi.hoisted(() => ({
	collaboration: true,
	organizationLimit: 10,
	membershipLimit: 100
}));
const hooks = vi.hoisted((): { current: OrganizationHooks } => ({ current: {} }));

vi.mock('@repo/product-config/src/config/organizations.ts', () => ({
	ORGANIZATION_CONFIG: config
}));
vi.mock('./hooks', () => ({ organizationHooks: () => hooks.current }));

beforeEach(() => {
	stubAuthEnv();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
	Object.assign(config, { collaboration: true, organizationLimit: 10, membershipLimit: 100 });
	hooks.current = {};
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

const mutations = api.organizations.mutations;
const refused = (code: string) => ({ code });

async function team(t: Harness, roles: Array<'owner' | 'admin' | 'member'>) {
	const owner = await signedIn(t);
	const organizationId = await createOrganization(owner);
	const others: Array<SignedIn & { memberId: string }> = [];
	for (const role of roles) {
		const person = await signedIn(t);
		others.push({ ...person, memberId: await addMember(t, organizationId, person.id, role) });
	}
	const ownerMemberId = (await memberRows(t, organizationId)).find(
		(row) => row.userId === owner.id
	)?._id;
	if (!ownerMemberId) throw new Error('owner member row missing');
	return { organizationId, owner: { ...owner, memberId: ownerMemberId }, others };
}

describe('organization mutations', () => {
	it('refuses a non-member in every function that takes an organization', async () => {
		const t = harness();
		const { organizationId, owner } = await team(t, []);
		const stranger = await signedIn(t);
		const args = { organizationId };
		const memberArgs = { organizationId, memberId: owner.memberId };

		expect(
			await refusals([
				() => stranger.caller.mutation(mutations.update, { ...args, name: 'Taken' }),
				() => stranger.caller.mutation(mutations.remove, args),
				() => stranger.caller.mutation(mutations.setActive, args),
				() => stranger.caller.mutation(mutations.removeMember, memberArgs),
				() => stranger.caller.mutation(mutations.leave, args),
				() =>
					stranger.caller.mutation(mutations.updateMemberRole, { ...memberArgs, role: 'member' })
			])
		).toEqual(Array(6).fill(refused('USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION')));
		expect(await memberRows(t, organizationId)).toHaveLength(1);
	});

	it('creates an organization with the caller as owner up to the organization limit', async () => {
		config.organizationLimit = 2;
		const t = harness();
		const founder = await signedIn(t);

		const first = await createOrganization(founder);
		await createOrganization(founder);

		expect((await memberRows(t, first)).map((row) => [row.userId, row.role])).toEqual([
			[founder.id, 'owner']
		]);
		expect(
			await refusal(founder.caller.mutation(mutations.create, { name: 'Third', slug: 'third' }))
		).toEqual(refused('YOU_HAVE_REACHED_THE_MAXIMUM_NUMBER_OF_ORGANIZATIONS'));
	});

	it('lets an owner update, remove members and delete, and refuses lower roles', async () => {
		const t = harness();
		const {
			organizationId,
			owner,
			others: [admin, member]
		} = await team(t, ['admin', 'member']);

		expect(
			await refusal(member.caller.mutation(mutations.update, { organizationId, name: 'Mine' }))
		).toEqual(refused('YOU_ARE_NOT_ALLOWED_TO_UPDATE_THIS_ORGANIZATION'));
		expect(
			await refusal(
				member.caller.mutation(mutations.removeMember, { organizationId, memberId: admin.memberId })
			)
		).toEqual(refused('YOU_ARE_NOT_ALLOWED_TO_DELETE_THIS_MEMBER'));
		expect(await refusal(admin.caller.mutation(mutations.remove, { organizationId }))).toEqual(
			refused('YOU_ARE_NOT_ALLOWED_TO_DELETE_THIS_ORGANIZATION')
		);

		await owner.caller.mutation(mutations.update, { organizationId, name: 'Renamed' });
		await owner.caller.mutation(mutations.removeMember, {
			organizationId,
			memberId: member.memberId
		});
		expect((await memberRows(t, organizationId)).map((row) => row.userId)).toEqual([
			owner.id,
			admin.id
		]);
		await owner.caller.mutation(mutations.remove, { organizationId });
		expect(await memberRows(t, organizationId)).toEqual([]);
	});

	it('keeps the last owner from leaving, being removed or being demoted', async () => {
		const t = harness();
		const {
			organizationId,
			owner,
			others: [admin]
		} = await team(t, ['admin']);
		const ownerArgs = { organizationId, memberId: owner.memberId };

		expect(await refusal(owner.caller.mutation(mutations.leave, { organizationId }))).toEqual(
			refused('YOU_CANNOT_LEAVE_THE_ORGANIZATION_AS_THE_ONLY_OWNER')
		);
		expect(await refusal(admin.caller.mutation(mutations.removeMember, ownerArgs))).toEqual(
			refused('YOU_CANNOT_LEAVE_THE_ORGANIZATION_AS_THE_ONLY_OWNER')
		);
		expect(
			await refusal(
				owner.caller.mutation(mutations.updateMemberRole, { ...ownerArgs, role: 'admin' })
			)
		).toEqual(refused('YOU_CANNOT_LEAVE_THE_ORGANIZATION_WITHOUT_AN_OWNER'));
		expect((await memberRows(t, organizationId)).map((row) => row.role)).toEqual([
			'owner',
			'admin'
		]);
	});

	it('keeps an open owner while a closed co-owner and another member remain', async () => {
		const t = harness();
		const {
			organizationId,
			owner,
			others: [closedOwner, member]
		} = await team(t, ['owner', 'member']);
		await closeAccount(t, closedOwner.id);
		const ownerArgs = { organizationId, memberId: owner.memberId };

		expect(
			await refusals([
				() => owner.caller.mutation(mutations.leave, { organizationId }),
				() => owner.caller.mutation(mutations.removeMember, ownerArgs),
				() => owner.caller.mutation(mutations.updateMemberRole, { ...ownerArgs, role: 'admin' })
			])
		).toEqual(Array(3).fill(refused('OPEN_OWNER_REQUIRED')));
		expect((await memberRows(t, organizationId)).map((row) => row.role)).toEqual([
			'owner',
			'owner',
			'member'
		]);

		await owner.caller.mutation(mutations.removeMember, {
			organizationId,
			memberId: member.memberId
		});
		await owner.caller.mutation(mutations.leave, { organizationId });
		expect((await memberRows(t, organizationId)).map((row) => row.userId)).toEqual([
			closedOwner.id
		]);
	});

	it('lets a member leave', async () => {
		const t = harness();
		const {
			organizationId,
			owner,
			others: [member]
		} = await team(t, ['member']);

		await member.caller.mutation(mutations.leave, { organizationId });

		expect((await memberRows(t, organizationId)).map((row) => row.userId)).toEqual([owner.id]);
	});

	it('runs the remove-member hooks for leave and for removal', async () => {
		const t = harness();
		const {
			organizationId,
			owner,
			others: [leaving, removed]
		} = await team(t, ['member', 'member']);
		const calls: string[] = [];
		hooks.current = {
			beforeRemoveMember: async ({ user, organization }) => {
				calls.push(`before ${user.id} ${organization.id}`);
			},
			afterRemoveMember: async ({ member, user }) => {
				calls.push(`after ${user.id} ${member.organizationId}`);
			}
		};

		await leaving.caller.mutation(mutations.leave, { organizationId });
		await owner.caller.mutation(mutations.removeMember, {
			organizationId,
			memberId: removed.memberId
		});

		expect(calls).toEqual([
			`before ${leaving.id} ${organizationId}`,
			`after ${leaving.id} ${organizationId}`,
			`before ${removed.id} ${organizationId}`,
			`after ${removed.id} ${organizationId}`
		]);
	});

	it('leaves the member in place when a remove-member hook throws', async () => {
		const t = harness();
		const {
			organizationId,
			owner,
			others: [leaving, removed]
		} = await team(t, ['member', 'member']);
		hooks.current = {
			afterRemoveMember: () => {
				throw new Error('seat hook refused');
			}
		};

		expect(await refusal(leaving.caller.mutation(mutations.leave, { organizationId }))).toMatch(
			'seat hook refused'
		);
		expect(
			await refusal(
				owner.caller.mutation(mutations.removeMember, {
					organizationId,
					memberId: removed.memberId
				})
			)
		).toMatch('seat hook refused');
		expect(await memberRows(t, organizationId)).toHaveLength(3);
	});

	it('refuses an impersonated session and a closed account', async () => {
		const t = harness();
		const admin = await signedIn(t);
		const impersonated = await signedIn(t, { impersonatedBy: admin.id });
		const closed = await signedIn(t);
		await closeAccount(t, closed.id);
		const args = { name: 'Acme', slug: 'acme-refused' };

		expect(await refusal(impersonated.caller.mutation(mutations.create, args))).toEqual(
			refused('IMPERSONATION_NOT_ALLOWED')
		);
		expect(await refusal(closed.caller.mutation(mutations.create, args))).toBe('Unauthenticated');
		expect(
			await t.query(components.betterAuth.adapter.findMany, {
				model: 'organization',
				paginationOpts: { cursor: null, numItems: 10 }
			})
		).toMatchObject({ page: [] });
	});

	it('refuses every organization function while collaboration is off', async () => {
		const t = harness();
		const { organizationId, owner } = await team(t, []);
		config.collaboration = false;
		const args = { organizationId };
		const memberArgs = { organizationId, memberId: owner.memberId };
		const queries = api.organizations.queries;

		expect(
			await refusals([
				() => owner.caller.mutation(mutations.create, { name: 'Acme', slug: 'off' }),
				() => owner.caller.mutation(mutations.update, { ...args, name: 'Off' }),
				() => owner.caller.mutation(mutations.remove, args),
				() => owner.caller.mutation(mutations.setActive, args),
				() => owner.caller.mutation(mutations.removeMember, memberArgs),
				() => owner.caller.mutation(mutations.leave, args),
				() => owner.caller.mutation(mutations.updateMemberRole, { ...memberArgs, role: 'admin' }),
				() => owner.caller.query(queries.overview, {}),
				() => owner.caller.query(queries.detail, args)
			])
		).toEqual(Array(9).fill(refused('ORGANIZATIONS_DISABLED')));
	});

	it('sets and clears the active organization of the session', async () => {
		const t = harness();
		const {
			organizationId,
			others: [member]
		} = await team(t, ['member']);

		await member.caller.mutation(mutations.setActive, { organizationId });
		expect((await sessionRows(t, member.id))[0]?.activeOrganizationId).toBe(organizationId);
		await member.caller.mutation(mutations.setActive, { organizationId: null });
		expect((await sessionRows(t, member.id))[0]?.activeOrganizationId ?? null).toBeNull();
	});

	it.each(['leave', 'demote'] as const)(
		'lets the first owner %s when the second owner is beyond row 100 at membershipLimit 150',
		async (operation) => {
			config.membershipLimit = 150;
			const t = harness();
			const { organizationId, owner } = await team(t, []);
			for (let row = 0; row < 100; row++) {
				await t.mutation(components.betterAuth.adapter.create, {
					input: {
						model: 'member',
						data: { organizationId, userId: `filler-${row}`, role: 'member', createdAt: Date.now() }
					}
				});
			}
			const second = await signedIn(t);
			await addMember(t, organizationId, second.id, 'owner');

			if (operation === 'leave') {
				await owner.caller.mutation(mutations.leave, { organizationId });
			} else {
				await owner.caller.mutation(mutations.updateMemberRole, {
					organizationId,
					memberId: owner.memberId,
					role: 'admin'
				});
			}

			const owners = (await memberRows(t, organizationId)).filter((row) => row.role === 'owner');
			expect(owners.map((row) => row.userId)).toEqual([second.id]);
		}
	);
});
