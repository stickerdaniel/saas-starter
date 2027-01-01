// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../convex/_generated/api';
import {
	createSession,
	createUser,
	harness,
	HOUR,
	rawInsert,
	rawRows,
	stubAuthEnv,
	type Harness
} from './lifecycle.fixtures';

const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_3 like Mac OS X) Safari/604.1';

beforeEach(() => stubAuthEnv());
afterEach(() => vi.unstubAllEnvs());

const addSession = (t: Harness, userId: string, fields: Record<string, unknown> = {}) => {
	const now = Date.now();
	return rawInsert(t, 'session', {
		userId,
		token: crypto.randomUUID(),
		expiresAt: now + HOUR,
		createdAt: now,
		updatedAt: now,
		...fields
	});
};

async function signedIn(t: Harness, fields: Parameters<typeof createUser>[1] = {}) {
	const user = await createUser(t, fields);
	const session = await createSession(t, user.id);
	return {
		userId: user.id,
		sessionId: session.id,
		caller: t.withIdentity({ subject: user.id, sessionId: session.id })
	};
}

const sessionIds = async (t: Harness, userId: string) =>
	(await rawRows(t, 'session', 'userId', userId)).map(({ _id }) => _id).toSorted();

describe('the devices of an account', () => {
	it('lists this device first and then the last used, without IP address and token', async () => {
		const t = harness();
		const { userId, sessionId, caller } = await signedIn(t);
		const now = Date.now();
		const old = await addSession(t, userId, { updatedAt: now - 72 * HOUR });
		const phone = await addSession(t, userId, {
			updatedAt: now + HOUR,
			userAgent: PHONE,
			ipAddress: '203.0.113.7'
		});

		const devices = await caller.query(api.account.devices.list, {});

		expect(devices).toEqual([
			{ sessionId, userAgent: null, lastUsedAt: expect.any(Number), isCurrent: true },
			{ sessionId: phone, userAgent: PHONE, lastUsedAt: now + HOUR, isCurrent: false },
			{ sessionId: old, userAgent: null, lastUsedAt: now - 72 * HOUR, isCurrent: false }
		]);
	});

	it('reads the newest sessions of an account with more than it shows', async () => {
		const t = harness();
		const { userId, caller } = await signedIn(t);
		for (let count = 0; count < 100; count++) await addSession(t, userId);
		const newest = await addSession(t, userId);

		const devices = await caller.query(api.account.devices.list, {});

		expect(devices).toHaveLength(100);
		expect(devices.map((device) => device.sessionId)).toContain(newest);
	});

	it('leaves out ended sessions, impersonations and other accounts', async () => {
		const t = harness();
		const { userId, sessionId, caller } = await signedIn(t);
		const admin = await createUser(t, { role: 'admin' });
		await addSession(t, userId, { expiresAt: Date.now() - 1 });
		await createSession(t, userId, { impersonatedBy: admin.id });
		await createSession(t, admin.id);

		const devices = await caller.query(api.account.devices.list, {});

		expect(devices.map((device) => device.sessionId)).toEqual([sessionId]);
	});
});

describe('signing out a device', () => {
	it('ends that session and its app tokens and keeps the others', async () => {
		const t = harness();
		const { userId, sessionId, caller } = await signedIn(t);
		const lost = await createSession(t, userId);
		const other = await createSession(t, userId);
		const token = await rawInsert(t, 'oauthAccessToken', {
			token: 'access',
			clientId: 'client',
			sessionId: lost.id,
			userId,
			scopes: ['openid'],
			expiresAt: Date.now() + HOUR,
			createdAt: Date.now()
		});

		expect(await caller.mutation(api.account.devices.signOut, { sessionId: lost.id })).toEqual({
			ok: true
		});

		expect(await sessionIds(t, userId)).toEqual([sessionId, other.id].toSorted());
		const tokens = await rawRows(t, 'oauthAccessToken', 'userId', userId);
		expect(tokens.map(({ _id, revoked }) => [_id, typeof revoked])).toEqual([[token, 'number']]);
		await expect(
			t.withIdentity({ subject: userId, sessionId: lost.id }).query(api.account.devices.list, {})
		).rejects.toThrow('Unauthenticated');
	});

	it('leaves the session of another account alone', async () => {
		const t = harness();
		const { caller } = await signedIn(t);
		const stranger = await signedIn(t);

		await caller.mutation(api.account.devices.signOut, { sessionId: stranger.sessionId });

		expect(await sessionIds(t, stranger.userId)).toEqual([stranger.sessionId]);
	});

	it('ends every other session of the account', async () => {
		const t = harness();
		const { userId, sessionId, caller } = await signedIn(t);
		const stranger = await signedIn(t);
		const admin = await createUser(t, { role: 'admin' });
		await createSession(t, userId);
		await createSession(t, userId, { impersonatedBy: admin.id });

		await caller.mutation(api.account.devices.signOutOthers, {});

		expect(await sessionIds(t, userId)).toEqual([sessionId]);
		expect(await sessionIds(t, stranger.userId)).toEqual([stranger.sessionId]);
	});

	it('ends the sessions in which the admin impersonates others', async () => {
		const t = harness();
		const admin = await signedIn(t, { role: 'admin' });
		const member = await createUser(t);
		const own = await createSession(t, member.id);
		await createSession(t, member.id, { impersonatedBy: admin.userId });

		await admin.caller.mutation(api.account.devices.signOutOthers, {});

		expect(await sessionIds(t, member.id)).toEqual([own.id]);
		expect(await sessionIds(t, admin.userId)).toEqual([admin.sessionId]);
	});

	it('refuses an admin who impersonates the member', async () => {
		const t = harness();
		const { userId, sessionId } = await signedIn(t);
		const admin = await createUser(t, { role: 'admin' });
		const impersonation = await createSession(t, userId, { impersonatedBy: admin.id });
		const acting = t.withIdentity({ subject: userId, sessionId: impersonation.id });
		const devices = await acting.query(api.account.devices.list, {});
		const refused = { ok: false, code: 'IMPERSONATION_NOT_ALLOWED' };

		expect(devices.map((device) => device.sessionId)).toEqual([sessionId]);
		expect(await acting.mutation(api.account.devices.signOut, { sessionId })).toEqual(refused);
		expect(await acting.mutation(api.account.devices.signOutOthers, {})).toEqual(refused);

		expect(await sessionIds(t, userId)).toEqual([sessionId, impersonation.id].toSorted());
	});
});
