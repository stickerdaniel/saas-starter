// @vitest-environment node
import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../convex/_generated/api';
import {
	HOUR,
	closeAccount,
	createSession,
	createUser,
	harness,
	rawInsert,
	rawRows,
	stubAuthEnv,
	type Harness
} from './account/lifecycle.fixtures';

const TOUR = 'app-shell' as const;

beforeEach(() => {
	stubAuthEnv();
});

afterEach(() => {
	vi.unstubAllEnvs();
});

const signedIn = async (t: Harness) => {
	const user = await createUser(t);
	const session = await createSession(t, user.id);
	return { id: user.id, caller: t.withIdentity({ subject: user.id, sessionId: session.id }) };
};

const refusal = (call: Promise<unknown>) =>
	call.then(
		() => 'resolved',
		(error: unknown) => (error instanceof ConvexError ? error.data : String(error))
	);

const rows = (t: Harness) =>
	t.run(async (ctx) =>
		(await ctx.db.query('productTours').take(10)).map(({ userId, tourId, outcome, step }) => ({
			userId,
			tourId,
			...(outcome && { outcome }),
			...(step && { step })
		}))
	);

type Caller = Awaited<ReturnType<typeof signedIn>>['caller'];

const status = (caller: Caller, expectedUserId: string) =>
	caller.query(api.tours.status, { tourId: TOUR, expectedUserId });

const finish = (caller: Caller, expectedUserId: string, outcome: 'completed' | 'dismissed') =>
	caller.mutation(api.tours.finish, { tourId: TOUR, outcome, expectedUserId });

const progress = (caller: Caller, expectedUserId: string, step: 'community-chat' | 'ai-chat') =>
	caller.mutation(api.tours.progress, { tourId: TOUR, step, expectedUserId });

describe('tour status and finish', () => {
	it('keeps one row per user and tour and reports its last outcome', async () => {
		const t = harness();
		const user = await signedIn(t);
		expect(await status(user.caller, user.id)).toBeNull();

		await finish(user.caller, user.id, 'dismissed');
		await finish(user.caller, user.id, 'completed');

		expect(await status(user.caller, user.id)).toBe('completed');
		expect(await rows(t)).toEqual([{ userId: user.id, tourId: TOUR, outcome: 'completed' }]);
	});

	it('reads and writes only the session user’s row', async () => {
		const t = harness();
		const ada = await signedIn(t);
		const bea = await signedIn(t);
		await finish(ada.caller, ada.id, 'completed');

		expect(await status(bea.caller, bea.id)).toBeNull();
		await finish(bea.caller, bea.id, 'dismissed');

		expect(await status(ada.caller, ada.id)).toBe('completed');
		expect(await rows(t)).toEqual([
			{ userId: ada.id, tourId: TOUR, outcome: 'completed' },
			{ userId: bea.id, tourId: TOUR, outcome: 'dismissed' }
		]);
	});

	it('refuses a call that expects another user and writes nothing', async () => {
		const t = harness();
		const ada = await signedIn(t);
		const bea = await signedIn(t);
		await finish(bea.caller, bea.id, 'dismissed');

		expect(await refusal(status(ada.caller, bea.id))).toBe('Unauthenticated');
		expect(await refusal(finish(ada.caller, bea.id, 'completed'))).toBe('Unauthenticated');
		expect(await refusal(progress(ada.caller, bea.id, 'ai-chat'))).toBe('Unauthenticated');

		expect(await rows(t)).toEqual([{ userId: bea.id, tourId: TOUR, outcome: 'dismissed' }]);
	});

	it('refuses an impersonation session for both endpoints', async () => {
		const t = harness();
		const target = await createUser(t);
		const admin = await createUser(t, { role: 'admin' });
		const session = await createSession(t, target.id, { impersonatedBy: admin.id });
		const impersonating = t.withIdentity({ subject: target.id, sessionId: session.id });

		expect(await refusal(status(impersonating, target.id))).toBe('Unauthenticated');
		expect(await refusal(finish(impersonating, target.id, 'dismissed'))).toBe('Unauthenticated');
		expect(await refusal(progress(impersonating, target.id, 'ai-chat'))).toBe('Unauthenticated');
		expect(await rows(t)).toEqual([]);
	});

	it('refuses an anonymous caller, a visitor, an expired session and a closed account', async () => {
		const t = harness();
		const now = Date.now();
		const visitorId = await rawInsert(t, 'user', {
			name: 'Visitor',
			email: 'visitor@closure.test',
			emailVerified: false,
			isAnonymous: true,
			createdAt: now,
			updatedAt: now
		});
		const visitorSession = await createSession(t, visitorId);
		const visitor = t.withIdentity({ subject: visitorId, sessionId: visitorSession.id });
		const expiredUser = await createUser(t);
		const expiredSessionId = await rawInsert(t, 'session', {
			userId: expiredUser.id,
			token: crypto.randomUUID(),
			expiresAt: now - HOUR,
			createdAt: now - 2 * HOUR,
			updatedAt: now - 2 * HOUR
		});
		const expired = t.withIdentity({ subject: expiredUser.id, sessionId: expiredSessionId });
		const closed = await signedIn(t);
		await closeAccount(t, closed.id);

		const callers = [
			[t, 'anonymous'],
			[visitor, visitorId],
			[expired, expiredUser.id],
			[closed.caller, closed.id]
		] as const;
		for (const [caller, expectedUserId] of callers) {
			expect(await refusal(status(caller, expectedUserId))).toBe('Unauthenticated');
			expect(await refusal(finish(caller, expectedUserId, 'completed'))).toBe('Unauthenticated');
			expect(await refusal(progress(caller, expectedUserId, 'ai-chat'))).toBe('Unauthenticated');
		}
		expect(await rows(t)).toEqual([]);
	});

	it('stores the last shown step until an outcome replaces it', async () => {
		const t = harness();
		const user = await signedIn(t);
		await progress(user.caller, user.id, 'community-chat');
		await progress(user.caller, user.id, 'ai-chat');

		expect(await status(user.caller, user.id)).toEqual({ step: 'ai-chat' });
		expect(await rows(t)).toEqual([{ userId: user.id, tourId: TOUR, step: 'ai-chat' }]);

		await finish(user.caller, user.id, 'dismissed');
		expect(await status(user.caller, user.id)).toBe('dismissed');
		expect(await rows(t)).toEqual([{ userId: user.id, tourId: TOUR, outcome: 'dismissed' }]);
	});

	it.each(['completed', 'dismissed'] as const)(
		'keeps a %s outcome when a later step arrives',
		async (outcome) => {
			const t = harness();
			const user = await signedIn(t);
			await finish(user.caller, user.id, outcome);

			await progress(user.caller, user.id, 'ai-chat');

			expect(await status(user.caller, user.id)).toBe(outcome);
			expect(await rows(t)).toEqual([{ userId: user.id, tourId: TOUR, outcome }]);
		}
	);

	it('removes a stored step with the account and keeps other accounts’ rows', async () => {
		const t = harness();
		const ada = await signedIn(t);
		const bea = await signedIn(t);
		await progress(ada.caller, ada.id, 'ai-chat');
		await progress(bea.caller, bea.id, 'community-chat');
		const [doc] = await rawRows(t, 'user', '_id', ada.id);

		await t.mutation(internal.auth.onDelete, { model: 'user', doc });

		expect(await rows(t)).toEqual([{ userId: bea.id, tourId: TOUR, step: 'community-chat' }]);
	});
});
