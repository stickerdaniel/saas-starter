// @vitest-environment node
import { createClient } from '@convex-dev/better-auth';
import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { components } from '../convex/_generated/api';
import type { DataModel } from '../convex/_generated/dataModel';
import type { MutationCtx } from '../convex/_generated/server';
import type authSchema from '../convex-components/betterAuth/schema';
import {
	HOUR,
	closeAccount,
	createUser,
	harness,
	rawInsert,
	type Harness
} from './account/lifecycle.fixtures';
import { authComponent } from './authComponent';

const library = createClient<DataModel, typeof authSchema>(components.betterAuth);

const NOW = Date.UTC(2026, 11, 24, 12);

beforeEach(() => {
	vi.useFakeTimers({ now: NOW - HOUR, toFake: ['Date'] });
});

afterEach(() => {
	vi.useRealTimers();
});

type Identity = { subject: string; sessionId?: string };

const openSession = (t: Harness, userId: string, fields: Record<string, unknown> = {}) =>
	rawInsert(t, 'session', {
		userId,
		token: crypto.randomUUID(),
		expiresAt: NOW + HOUR,
		createdAt: NOW - HOUR,
		updatedAt: NOW - HOUR,
		...fields
	});

const update = (t: Harness, id: string, fields: { banned: boolean }) =>
	t.mutation(components.betterAuth.adapter.updateOne, {
		input: { model: 'user', where: [{ field: '_id', operator: 'eq', value: id }], update: fields }
	});

const remove = (t: Harness, model: 'user' | 'session', id: string) =>
	t.mutation(components.betterAuth.adapter.deleteOne, {
		input: { model, where: [{ field: '_id', operator: 'eq', value: id }] }
	});

const signedIn =
	(
		session: Record<string, unknown> = {},
		then?: (t: Harness, ids: { userId: string; sessionId: string }) => Promise<unknown>
	) =>
	async (t: Harness): Promise<Identity> => {
		const { id: userId } = await createUser(t);
		const sessionId = await openSession(t, userId, session);
		await then?.(t, { userId, sessionId });
		return { subject: userId, sessionId };
	};

const impersonated =
	(admin: 'open' | 'closed' | 'deleted') =>
	async (t: Harness): Promise<Identity> => {
		const actor = await createUser(t, { role: 'admin' });
		const identity = await signedIn({ impersonatedBy: actor.id })(t);
		if (admin === 'closed') await closeAccount(t, actor.id);
		if (admin === 'deleted') await remove(t, 'user', actor.id);
		return identity;
	};

type Caller = [name: string, identity: (t: Harness) => Promise<Identity | null>];

const admitted: Caller[] = [
	['a live session', signedIn()],
	['a session with one millisecond left', signedIn({ expiresAt: NOW + 1 })],
	[
		'a banned user whose session still stands',
		signedIn({}, (t, { userId }) => update(t, userId, { banned: true }))
	],
	[
		'a visitor',
		async (t) => {
			const { id } = await createUser(t, { isAnonymous: true });
			return { subject: id, sessionId: await openSession(t, id) };
		}
	],
	['an impersonation by an open admin', impersonated('open')]
];

const refusedByBoth: Caller[] = [
	['no identity', async () => null],
	['an expired session', signedIn({ expiresAt: NOW - 1 })],
	['a session that expires in this millisecond', signedIn({ expiresAt: NOW })],
	['a revoked session', signedIn({}, (t, { sessionId }) => remove(t, 'session', sessionId))],
	[
		'a deleted user whose session still stands',
		signedIn({}, (t, { userId }) => remove(t, 'user', userId))
	],
	[
		'a session id that is no id',
		async (t) => ({ ...(await signedIn()(t)), sessionId: 'not-an-id' })
	],
	['a subject that is no id', async (t) => ({ ...(await signedIn()(t)), subject: 'not-an-id' })]
];

const refusedHereOnly: Caller[] = [
	['a closed account', signedIn({}, (t, { userId }) => closeAccount(t, userId))],
	['an impersonation by a closed admin', impersonated('closed')],
	['an impersonation by a deleted admin', impersonated('deleted')],
	[
		'the session of another user',
		async (t) => ({ ...(await signedIn()(t)), subject: (await createUser(t)).id })
	]
];

/** What the code under test reads, taken out of `run`, which serializes its result. */
const inFunction = async <Read>(
	t: Pick<Harness, 'run'>,
	read: (ctx: MutationCtx) => Promise<Read>
) => {
	const answers: Read[] = [];
	await t.run(async (ctx) => void answers.push(await read(ctx)));
	return answers[0]!;
};

const ask = async (identity: Caller[1]) => {
	const t = harness();
	const caller = await identity(t);
	vi.setSystemTime(NOW);
	return await inFunction(caller ? t.withIdentity(caller) : t, async (ctx) => ({
		subject: caller?.subject,
		here: await authComponent.safeGetAuthUser(ctx),
		library: await library.safeGetAuthUser(ctx),
		orError: await authComponent.getAuthUser(ctx).catch((error: unknown) => error)
	}));
};

describe('the caller of a Convex function', () => {
	it.each(admitted)('is the user the library reads for %s', async (_name, identity) => {
		const { subject, here, library: expected, orError } = await ask(identity);
		expect(here).toMatchObject({ _id: subject });
		expect(here).toEqual(expected);
		expect(orError).toEqual(here);
	});

	it.each(refusedByBoth)('is nobody for %s, as in the library', async (_name, identity) => {
		const { here, library: expected, orError } = await ask(identity);
		expect(here).toBeUndefined();
		expect(expected).toBeUndefined();
		expect(orError).toBeInstanceOf(ConvexError);
		expect(orError).toMatchObject({ data: 'Unauthenticated' });
	});

	it.each(refusedHereOnly)(
		'is nobody for %s, which the library admits',
		async (_name, identity) => {
			const { here, library: admits, orError } = await ask(identity);
			expect(here).toBeUndefined();
			expect(admits).toBeDefined();
			expect(orError).toMatchObject({ data: 'Unauthenticated' });
		}
	);

	it('is nobody for a token without a session id', async () => {
		const t = harness();
		const { id } = await createUser(t);
		const { here } = await inFunction(t.withIdentity({ subject: id }), async (ctx) => ({
			here: await authComponent.safeGetAuthUser(ctx)
		}));
		expect(here).toBeUndefined();
	});
});

describe('a user read by id', () => {
	it('is the row the library reads, or null for a deleted user and a malformed id', async () => {
		const t = harness();
		const ada = await createUser(t);
		const gone = await createUser(t);
		await remove(t, 'user', gone.id);
		await t.run(async (ctx) => {
			const row = await authComponent.getAnyUserById(ctx, ada.id);
			expect(row).toMatchObject({ _id: ada.id, email: ada.email });
			expect(row).toEqual(await library.getAnyUserById(ctx, ada.id));
			expect(await authComponent.getAnyUserById(ctx, gone.id)).toBeNull();
			expect(await authComponent.getAnyUserById(ctx, 'not-an-id')).toBeNull();
		});
	});
});
