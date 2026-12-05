// @vitest-environment node
/// <reference types="vite/client" />
import { createEmailVerificationToken } from 'better-auth/api';
import { hashPassword } from 'better-auth/crypto';
import { convexTest } from 'convex-test';
import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components } from '../../convex/_generated/api';
import schema from '../../convex/schema';
import authSchema from '../../convex-components/betterAuth/schema';
import { preloadComponent } from '../convexComponents.fixtures';
import { convexModules, preloadModules } from '../convexTest.modules';
import { signInAs } from '../sessions.fixtures';
import { SUPPORT_ERROR_CODES } from './errors';

const betterAuthModules = await preloadModules(
	import.meta.glob('../../convex-components/betterAuth/**/*.ts')
);
const agentComponent = await preloadComponent.agent();
const rateLimiterComponent = await preloadComponent.rateLimiter();

const SITE_URL = 'https://visitor-session.test';
const SECRET = 'visitor-session-test-secret-value';
const PASSWORD = 'correct horse battery staple';

const harness = () => {
	const t = convexTest(schema, convexModules);
	t.registerComponent('betterAuth', authSchema, betterAuthModules);
	agentComponent.register(t);
	rateLimiterComponent.register(t);
	return t;
};
type Harness = ReturnType<typeof harness>;

const documentId = (document: unknown) => (document as { _id: string })._id;

const session = (t: Harness, isAnonymous: boolean, email?: string) =>
	signInAs(t, isAnonymous ? 'visitor' : 'account', email);

async function failure(call: Promise<unknown>) {
	const error = await call.then(
		() => undefined,
		(reason: unknown) => reason
	);
	if (error === undefined) throw new Error('Expected the call to fail');
	return error instanceof ConvexError ? error.data : 'rejected';
}

const threadRows = (t: Harness) => t.run((ctx) => ctx.db.query('supportThreads').take(100));

const seedLegacyThread = (t: Harness, userId: string) =>
	t.run(async (ctx) => {
		const { _id: threadId } = await ctx.runMutation(components.agent.threads.createThread, {
			userId
		});
		await ctx.db.insert('supportThreads', {
			threadId,
			userId,
			status: 'open',
			createdAt: 1,
			updatedAt: 2
		});
		return threadId;
	});

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	vi.stubEnv('SITE_URL', SITE_URL);
	vi.stubEnv('BETTER_AUTH_SECRET', SECRET);
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
});

describe('support identity', () => {
	it('gives a caller who presents another visitor id nothing', async () => {
		const t = harness();
		const victim = await session(t, true);
		const { threadId } = await victim.caller.mutation(api.support.threads.createThread, {});
		await victim.caller.mutation(api.support.threads.updateNotificationEmail, {
			threadId,
			email: 'victim@example.com'
		});
		const stranger = await session(t, true);
		const presented = { threadId, anonymousUserId: victim.userId };
		const listing = {
			paginationOpts: { numItems: 10, cursor: null },
			anonymousUserId: victim.userId
		};
		const takeover = { threadId, email: 'attacker@example.com', anonymousUserId: victim.userId };

		for (const caller of [t, stranger.caller]) {
			await failure(caller.query(api.support.threads.getThread, presented));
			await failure(caller.query(api.support.threads.listThreads, listing));
			await failure(caller.mutation(api.support.threads.updateNotificationEmail, takeover));
		}
		expect(await failure(t.query(api.support.threads.getThread, { threadId }))).toEqual({
			code: SUPPORT_ERROR_CODES.authenticationRequired
		});
		expect((await threadRows(t))[0]).toMatchObject({
			userId: victim.userId,
			notificationEmail: 'victim@example.com'
		});
	});

	it('gives a caller who presents anon_1 nothing', async () => {
		const t = harness();

		const presented = { title: 'Help', anonymousUserId: 'anon_1' };

		await failure(t.mutation(api.support.threads.createThread, presented));
		expect(await failure(t.mutation(api.support.threads.createThread, {}))).toEqual({
			code: SUPPORT_ERROR_CODES.authenticationRequired
		});
		expect(await threadRows(t)).toEqual([]);
	});

	it('keeps a second visitor session from reading or claiming the first one threads', async () => {
		const t = harness();
		const first = await session(t, true);
		const { threadId } = await first.caller.mutation(api.support.threads.createThread, {});
		const second = await session(t, true);

		expect(await failure(second.caller.query(api.support.threads.getThread, { threadId }))).toEqual(
			{ code: SUPPORT_ERROR_CODES.threadForbidden }
		);
		const listed = await second.caller.query(api.support.threads.listThreads, {});
		expect(listed.page).toEqual([]);
		expect(
			await failure(
				second.caller.mutation(api.support.migration.claimLegacyThreads, {
					legacyUserId: first.userId
				})
			)
		).toEqual({ code: SUPPORT_ERROR_CODES.anonymousUserInvalid });
		expect((await threadRows(t))[0]?.userId).toBe(first.userId);
	});

	it('moves the legacy threads of a presented id to one visitor session, once', async () => {
		const t = harness();
		const legacyUserId = `anon_${crypto.randomUUID()}`;
		const threadId = await seedLegacyThread(t, legacyUserId);
		const first = await session(t, true);
		const second = await session(t, true);
		const account = await session(t, false);

		expect(
			await failure(
				account.caller.mutation(api.support.migration.claimLegacyThreads, { legacyUserId })
			)
		).toEqual({ code: SUPPORT_ERROR_CODES.authenticationRequired });
		await expect(
			first.caller.mutation(api.support.migration.claimLegacyThreads, { legacyUserId })
		).resolves.toEqual({ migratedCount: 1 });
		expect(
			await failure(
				second.caller.mutation(api.support.migration.claimLegacyThreads, { legacyUserId })
			)
		).toEqual({ code: SUPPORT_ERROR_CODES.anonymousUserInvalid });

		await expect(
			first.caller.query(api.support.threads.getThread, { threadId })
		).resolves.toMatchObject({ _id: threadId });
		expect((await threadRows(t))[0]?.userId).toBe(first.userId);
	});

	it('refuses the retired migration of a presented legacy id', async () => {
		const t = harness();
		const legacyUserId = `anon_${crypto.randomUUID()}`;
		await seedLegacyThread(t, legacyUserId);
		const account = await session(t, false);

		expect(
			await failure(
				account.caller.mutation(api.support.migration.migrateAnonymousTickets, {
					anonymousUserId: legacyUserId
				})
			)
		).toEqual({ code: SUPPORT_ERROR_CODES.anonymousUserInvalid });
		expect((await threadRows(t))[0]?.userId).toBe(legacyUserId);
	});
});

describe('signing in from a visitor session', () => {
	const post = (t: Harness, path: string, body: object, cookie?: string) =>
		t.fetch(`/api/auth${path}`, {
			method: 'POST',
			headers: {
				origin: SITE_URL,
				'content-type': 'application/json',
				...(cookie ? { cookie } : {})
			},
			body: JSON.stringify(body)
		});

	const cookieOf = (response: Response) =>
		response.headers
			.getSetCookie()
			.map((header) => header.split(';')[0])
			.join('; ');

	async function account(t: Harness, email: string) {
		const { userId } = await session(t, false, email);
		const password = await hashPassword(PASSWORD);
		const now = Date.now();
		await t.mutation(components.betterAuth.adapter.create, {
			input: {
				model: 'account',
				data: {
					userId,
					accountId: userId,
					providerId: 'credential',
					password,
					createdAt: now,
					updatedAt: now
				}
			}
		});
		return userId;
	}

	async function visitorSession(t: Harness) {
		const response = await post(t, '/sign-in/anonymous', {});
		expect(response.status).toBe(200);
		const { user } = (await response.json()) as { user: { id: string } };
		const row = await t.query(components.betterAuth.adapter.findOne, {
			model: 'session',
			where: [{ field: 'userId', value: user.id }]
		});
		return {
			userId: user.id,
			cookie: cookieOf(response),
			caller: t.withIdentity({ subject: user.id, sessionId: documentId(row) })
		};
	}

	it('moves the visitor threads to the account', async () => {
		const t = harness();
		const accountId = await account(t, 'ada@example.com');
		const visitor = await visitorSession(t);
		const { threadId } = await visitor.caller.mutation(api.support.threads.createThread, {
			title: 'Billing'
		});

		const signedIn = await post(
			t,
			'/sign-in/email',
			{ email: 'ada@example.com', password: PASSWORD },
			visitor.cookie
		);

		expect(signedIn.status).toBe(200);
		expect((await threadRows(t)).find((row) => row.threadId === threadId)).toMatchObject({
			userId: accountId,
			userName: 'Ada',
			userEmail: 'ada@example.com'
		});
	});

	async function signUpFromVisitor(t: Harness, email: string) {
		vi.stubEnv('CAPABILITY_PROFILE', 'test');
		const visitor = await visitorSession(t);
		const { threadId } = await visitor.caller.mutation(api.support.threads.createThread, {});
		const signedUp = await post(
			t,
			'/sign-up/email',
			{ email, password: PASSWORD, name: 'Ada' },
			visitor.cookie
		);
		expect(signedUp.status).toBe(200);
		const { user } = (await signedUp.json()) as { user: { id: string } };
		return { visitor, threadId, accountId: user.id };
	}

	const verify = async (t: Harness, email: string, accountId: string, cookie: string) =>
		t.fetch(
			`/api/auth/verify-email?token=${await createEmailVerificationToken(SECRET, email, undefined, 3600, { userId: accountId })}`,
			{ headers: { origin: SITE_URL, cookie } }
		);

	const pendingVisitorOf = async (t: Harness, accountId: string) =>
		(
			(await t.query(components.betterAuth.adapter.findOne, {
				model: 'user',
				where: [{ field: '_id', value: accountId }]
			})) as { pendingVisitorId?: string | null }
		).pendingVisitorId ?? null;

	it('moves the visitor threads when the visitor verifies their own sign-up', async () => {
		const t = harness();
		const email = 'ada@e2e.example.com';
		const { visitor, threadId, accountId } = await signUpFromVisitor(t, email);

		const verified = await verify(t, email, accountId, visitor.cookie);

		expect(verified.status).toBe(200);
		expect((await threadRows(t)).find((row) => row.threadId === threadId)?.userId).toBe(accountId);
	});

	it('uses the sign-up link of a visitor once', async () => {
		const t = harness();
		const email = 'ada@e2e.example.com';
		const { visitor, accountId } = await signUpFromVisitor(t, email);
		expect(await pendingVisitorOf(t, accountId)).toBe(visitor.userId);

		await verify(t, email, accountId, visitor.cookie);

		expect(await pendingVisitorOf(t, accountId)).toBeNull();
	});

	it('keeps the visitor threads when the visitor opens a verification link for another account', async () => {
		const t = harness();
		const email = 'mallory@e2e.example.com';
		const { accountId } = await signUpFromVisitor(t, email);
		const victim = await visitorSession(t);
		const { threadId } = await victim.caller.mutation(api.support.threads.createThread, {});

		const verified = await verify(t, email, accountId, victim.cookie);

		expect(verified.status).toBe(200);
		expect(cookieOf(verified)).toContain('session_token');
		expect((await threadRows(t)).find((row) => row.threadId === threadId)?.userId).toBe(
			victim.userId
		);
	});

	it('refuses an admin who impersonates a visitor and lets them impersonate an account', async () => {
		const t = harness();
		const adminId = await account(t, 'admin@example.com');
		await t.mutation(components.betterAuth.adapter.updateOne, {
			input: {
				model: 'user',
				where: [{ field: '_id', operator: 'eq', value: adminId }],
				update: { role: 'admin' }
			}
		});
		const { userId: accountId } = await session(t, false);
		const visitor = await visitorSession(t);
		const admin = cookieOf(
			await post(t, '/sign-in/email', { email: 'admin@example.com', password: PASSWORD })
		);

		const asVisitor = await post(t, '/admin/impersonate-user', { userId: visitor.userId }, admin);
		const asVisitorList = await post(
			t,
			'/admin/impersonate-user',
			{ userId: [visitor.userId] },
			admin
		);
		const asAccount = await post(t, '/admin/impersonate-user', { userId: accountId }, admin);

		expect(asVisitor.status).toBe(403);
		expect(asVisitorList.status).toBe(403);
		expect(asAccount.status).toBe(200);
	});

	it('refuses a visitor session over an account session', async () => {
		const t = harness();
		await account(t, 'ada@example.com');
		const signedIn = await post(t, '/sign-in/email', {
			email: 'ada@example.com',
			password: PASSWORD
		});

		const response = await post(t, '/sign-in/anonymous', {}, cookieOf(signedIn));

		expect(response.status).toBe(400);
	});
});
