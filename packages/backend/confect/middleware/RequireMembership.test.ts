// @vitest-environment node
import { FunctionSpec, GroupSpec } from '@confect/core';
import { FunctionImpl, GroupImpl, RegisteredFunctions } from '@confect/server';
import { makeFunctionReference } from 'convex/server';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { components } from '../../convex/_generated/api';
import databaseSchema from '../_generated/schema';
import {
	PASSWORD,
	SITE_URL,
	createSession,
	createUser,
	harness as accountHarness,
	rawRows,
	stubAuthEnv,
	type Harness
} from '../account/lifecycle.fixtures';
import type { OrganizationPreference } from '../organizations/activeOrganization';
import { refusal } from '../organizations/organizations.fixtures';
import RequireMembershipImpl from './RequireMembership.impl';
import RequireMembership, { CurrentOrganization } from './RequireMembership.spec';
import RequireUserImpl from './RequireUser.impl';
import RequireUser from './RequireUser.spec';

const preference = vi.hoisted((): { current: OrganizationPreference | undefined } => ({
	current: undefined
}));

vi.mock('../organizations/startPreference', () => ({
	get organizationStartPreference() {
		return preference.current;
	}
}));

beforeEach(() => {
	stubAuthEnv();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
	preference.current = undefined;
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

const Current = Schema.Struct({ organizationId: Schema.String, role: Schema.String });

const membershipGroup = GroupSpec.make()
	.middleware(RequireUser)
	.middleware(RequireMembership)
	.addFunction(FunctionSpec.publicQuery({ name: 'current', returns: () => Current }))
	.addFunction(FunctionSpec.publicMutation({ name: 'touch', returns: () => Current }));

const modules = {
	'../convex/membershipProbe.ts': async () =>
		RegisteredFunctions.buildForGroup<typeof membershipGroup>(
			databaseSchema,
			GroupImpl.make(databaseSchema, membershipGroup).pipe(
				Layer.provide([
					FunctionImpl.make(databaseSchema, membershipGroup, 'current', () =>
						Effect.gen(function* () {
							const { organizationId, role } = yield* CurrentOrganization;
							return { organizationId, role };
						})
					),
					FunctionImpl.make(databaseSchema, membershipGroup, 'touch', () =>
						Effect.gen(function* () {
							const { organizationId, role } = yield* CurrentOrganization;
							return { organizationId, role };
						})
					)
				]),
				Layer.provide(RequireMembershipImpl),
				Layer.provide(RequireUserImpl),
				GroupImpl.finalize
			)
		)
};

const harness = () => accountHarness({ modules, transactionLimits: true });

type CurrentResult = typeof Current.Type;
const currentQuery = makeFunctionReference<'query', Record<string, never>, CurrentResult>(
	'membershipProbe:current'
);
const touchMutation = makeFunctionReference<'mutation', Record<string, never>, CurrentResult>(
	'membershipProbe:touch'
);

let clock = Date.UTC(2030, 0, 1);
const tick = () => (clock += 1000);

const join = async (t: Harness, organizationId: string, userId: string, role = 'member') =>
	(
		(await t.mutation(components.betterAuth.adapter.create, {
			input: { model: 'member', data: { organizationId, userId, role, createdAt: tick() } }
		})) as { _id: string }
	)._id;

async function organization(t: Harness, owner: string, name = 'Acme') {
	const { _id: organizationId } = (await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'organization',
			data: { name, slug: crypto.randomUUID(), createdAt: tick() }
		}
	})) as { _id: string };
	await join(t, organizationId, owner, 'owner');
	return organizationId;
}

async function team(t: Harness, userId: string) {
	const organizationId = await organization(t, (await createUser(t)).id);
	await join(t, organizationId, userId);
	return organizationId;
}

const sessions = (t: Harness, userId: string) => rawRows(t, 'session', 'userId', userId);

const preferNamed =
	(name: string): OrganizationPreference =>
	async (ctx, organizationId) => {
		const row = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
			model: 'organization',
			where: [{ field: '_id', operator: 'eq', value: organizationId }]
		})) as { name: string } | null;
		return row?.name === name;
	};

type Scenario = (t: Harness, userId: string) => Promise<string>;

const scenarios: Array<[string, Scenario]> = [
	[
		'own organization and a later team start in the team',
		async (t, userId) => {
			await organization(t, userId);
			return team(t, userId);
		}
	],
	['only an own organization starts there', (t, userId) => organization(t, userId)],
	[
		'of two teams the earlier one wins',
		async (t, userId) => {
			await organization(t, userId);
			const earlier = await team(t, userId);
			await team(t, userId);
			return earlier;
		}
	],
	[
		'an own organization that gained a member wins over a later team',
		async (t, userId) => {
			const own = await organization(t, userId);
			await team(t, userId);
			await join(t, own, (await createUser(t)).id);
			return own;
		}
	],
	[
		'a team at membership 101 behind 100 single-member organizations wins',
		async (t, userId) => {
			for (let index = 0; index < 100; index++) await organization(t, userId);
			return team(t, userId);
		}
	],
	[
		'a product preference wins over an earlier team',
		async (t, userId) => {
			await organization(t, userId);
			await team(t, userId);
			preference.current = preferNamed('Preferred');
			return organization(t, userId, 'Preferred');
		}
	]
];

describe('start organization', { timeout: 120_000 }, () => {
	it.each(scenarios)('new session: %s', async (_name, scenario) => {
		const t = harness();
		const user = await createUser(t, { password: PASSWORD });
		const expected = await scenario(t, user.id);

		const response = await t.fetch('/api/auth/sign-in/email', {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: SITE_URL },
			body: JSON.stringify({ email: user.email, password: PASSWORD })
		});

		expect(response.status).toBe(200);
		expect((await sessions(t, user.id)).map((row) => row.activeOrganizationId)).toEqual([expected]);
	});

	it.each(scenarios)('CurrentOrganization fallback: %s', async (_name, scenario) => {
		const t = harness();
		const user = await createUser(t);
		const expected = await scenario(t, user.id);
		const session = await createSession(t, user.id);
		const caller = t.withIdentity({ subject: user.id, sessionId: session.id });
		const before = await sessions(t, user.id);

		expect((await caller.query(currentQuery, {})).organizationId).toBe(expected);
		expect((await caller.mutation(touchMutation, {})).organizationId).toBe(expected);
		expect(await sessions(t, user.id)).toEqual(before);
	});
});

describe('CurrentOrganization', () => {
	it('resolves the live active organization and its role without writing the session', async () => {
		const t = harness();
		const user = await createUser(t);
		const own = await organization(t, user.id);
		await team(t, user.id);
		const session = await createSession(t, user.id, { activeOrganizationId: own });
		const caller = t.withIdentity({ subject: user.id, sessionId: session.id });
		const before = await sessions(t, user.id);

		expect(await caller.query(currentQuery, {})).toEqual({ organizationId: own, role: 'owner' });
		expect(await caller.mutation(touchMutation, {})).toEqual({
			organizationId: own,
			role: 'owner'
		});
		expect(await sessions(t, user.id)).toEqual(before);
	});

	it('falls back to the start organization for a stale active organization without writing the session', async () => {
		const t = harness();
		const user = await createUser(t);
		await organization(t, user.id);
		const stale = await team(t, user.id);
		const later = await team(t, user.id);
		await t.mutation(components.betterAuth.adapter.deleteOne, {
			input: {
				model: 'member',
				where: [
					{ field: 'organizationId', operator: 'eq', value: stale },
					{ field: 'userId', operator: 'eq', value: user.id }
				]
			}
		});
		const session = await createSession(t, user.id, { activeOrganizationId: stale });
		const caller = t.withIdentity({ subject: user.id, sessionId: session.id });
		const before = await sessions(t, user.id);

		expect(await caller.query(currentQuery, {})).toEqual({
			organizationId: later,
			role: 'member'
		});
		expect(await caller.mutation(touchMutation, {})).toEqual({
			organizationId: later,
			role: 'member'
		});
		expect(await sessions(t, user.id)).toEqual(before);
		expect(before.map((row) => row.activeOrganizationId)).toEqual([stale]);
	});

	it('refuses a caller without any membership', async () => {
		const t = harness();
		const user = await createUser(t);
		const session = await createSession(t, user.id);
		const caller = t.withIdentity({ subject: user.id, sessionId: session.id });

		expect([
			await refusal(caller.query(currentQuery, {})),
			await refusal(caller.mutation(touchMutation, {}))
		]).toEqual(Array(2).fill({ code: 'ORGANIZATION_MEMBERSHIP_REQUIRED' }));
	});
});
