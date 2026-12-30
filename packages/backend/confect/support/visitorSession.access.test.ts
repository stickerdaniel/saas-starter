// @vitest-environment node
/// <reference types="vite/client" />
import { createEmailVerificationToken } from 'better-auth/api';
import { hashPassword } from 'better-auth/crypto';
import type { EmailId } from '@convex-dev/resend';
import { convexTest } from 'convex-test';
import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components } from '../../convex/_generated/api';
import schema from '../../convex/schema';
import authSchema from '../../convex-components/betterAuth/schema';
import { preloadComponent } from '../convexComponents.fixtures';
import { convexModules, preloadModules } from '../convexTest.modules';
import { signInAs } from '../sessions.fixtures';
import { resend } from '../emails/resend';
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
	vi.restoreAllMocks();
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

	it('moves the legacy threads of a presented id to one session, once', async () => {
		const t = harness();
		const legacyUserId = `anon_${crypto.randomUUID()}`;
		const threadId = await seedLegacyThread(t, legacyUserId);
		const first = await session(t, true);
		const second = await session(t, true);
		const account = await session(t, false);

		await expect(
			first.caller.mutation(api.support.migration.claimLegacyThreads, { legacyUserId })
		).resolves.toEqual({ migratedCount: 1 });
		for (const later of [second, account]) {
			expect(
				await failure(
					later.caller.mutation(api.support.migration.claimLegacyThreads, { legacyUserId })
				)
			).toEqual({ code: SUPPORT_ERROR_CODES.anonymousUserInvalid });
		}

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
	const post = (
		t: Harness,
		path: string,
		body: object,
		cookie?: string,
		origin = process.env.SITE_URL ?? ''
	) =>
		t.fetch(`/api/auth${path}`, {
			method: 'POST',
			headers: {
				origin,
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
		return { visitor, threadId, accountId: user.id, cookie: cookieOf(signedUp) };
	}

	const verify = async (t: Harness, email: string, accountId: string, cookie: string) =>
		t.fetch(
			`/api/auth/verify-email?token=${await createEmailVerificationToken(SECRET, email, undefined, 3600, { userId: accountId })}`,
			{ headers: { origin: SITE_URL, cookie } }
		);

	const accountRow = (t: Harness, accountId: string) =>
		t.query(components.betterAuth.adapter.findOne, {
			model: 'user',
			where: [{ field: '_id', value: accountId }]
		});

	const storeVisitor = (t: Harness, accountId: string, visitorId: string) =>
		t.mutation(components.betterAuth.adapter.updateOne, {
			input: {
				model: 'user',
				where: [{ field: '_id', operator: 'eq', value: accountId }],
				update: { emailVerified: true, pendingVisitorId: visitorId }
			}
		});

	it('leaves the visitor out of a new account', async () => {
		const t = harness();
		const { accountId } = await signUpFromVisitor(t, 'ada@e2e.example.com');

		const row = await accountRow(t, accountId);

		expect(row).toMatchObject({ email: 'ada@e2e.example.com' });
		expect(row).not.toHaveProperty('pendingVisitorId');
	});

	it('moves the visitor threads when the visitor verifies their own sign-up', async () => {
		const t = harness();
		const email = 'ada@e2e.example.com';
		const { visitor, threadId, accountId, cookie } = await signUpFromVisitor(t, email);

		const verified = await verify(t, email, accountId, browser(visitor.cookie, cookie));

		expect(verified.status).toBe(200);
		expect((await threadRows(t)).find((row) => row.threadId === threadId)?.userId).toBe(accountId);
	});

	const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
	const sha256 = async (bytes: Uint8Array<ArrayBuffer>) =>
		new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));

	async function passkeyFor(t: Harness, userId: string) {
		const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
			'sign',
			'verify'
		]);
		const { x, y } = await crypto.subtle.exportKey('jwk', keys.publicKey);
		const coordinate = (value?: string) => [0x58, 0x20, ...Buffer.from(value ?? '', 'base64url')];
		const coseKey = [0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, ...coordinate(x), 0x22];
		const credentialID = base64url(crypto.getRandomValues(new Uint8Array(16)));
		await t.mutation(components.betterAuth.adapter.create, {
			input: {
				model: 'passkey',
				data: {
					userId,
					credentialID,
					publicKey: Buffer.from([...coseKey, ...coordinate(y)]).toString('base64'),
					counter: 0,
					deviceType: 'singleDevice',
					backedUp: false
				}
			}
		});
		return { credentialID, privateKey: keys.privateKey };
	}

	const derSignature = (raw: Uint8Array) => {
		const integer = (half: Uint8Array) => {
			const trimmed = [...half].slice(
				Math.max(
					0,
					half.findIndex((byte) => byte !== 0)
				)
			);
			const padded = (trimmed[0] ?? 0) & 0x80 ? [0, ...trimmed] : trimmed;
			return [0x02, padded.length, ...padded];
		};
		const body = [...integer(raw.slice(0, 32)), ...integer(raw.slice(32))];
		return new Uint8Array([0x30, body.length, ...body]);
	};

	async function signInWithPasskey(t: Harness, userId: string) {
		const { credentialID, privateKey } = await passkeyFor(t, userId);
		const options = await t.fetch('/api/auth/passkey/generate-authenticate-options', {
			headers: { origin: SITE_URL }
		});
		const { challenge } = (await options.json()) as { challenge: string };
		const clientDataJSON = new TextEncoder().encode(
			JSON.stringify({ type: 'webauthn.get', challenge, origin: SITE_URL })
		);
		const authenticatorData = new Uint8Array([
			...(await sha256(new TextEncoder().encode(new URL(SITE_URL).hostname))),
			0x05,
			0,
			0,
			0,
			1
		]);
		const signed = new Uint8Array([...authenticatorData, ...(await sha256(clientDataJSON))]);
		const signature = await crypto.subtle.sign(
			{ name: 'ECDSA', hash: 'SHA-256' },
			privateKey,
			signed
		);
		return post(
			t,
			'/passkey/verify-authentication',
			{
				response: {
					id: credentialID,
					rawId: credentialID,
					type: 'public-key',
					clientExtensionResults: {},
					response: {
						clientDataJSON: base64url(clientDataJSON),
						authenticatorData: base64url(authenticatorData),
						signature: base64url(derSignature(new Uint8Array(signature)))
					}
				}
			},
			cookieOf(options)
		);
	}

	it('keeps the stored visitor of an account out of a passkey sign-in', async () => {
		const t = harness();
		const { visitor, accountId } = await signUpFromVisitor(t, 'ada@e2e.example.com');
		await storeVisitor(t, accountId, visitor.userId);

		const signedIn = await signInWithPasskey(t, accountId);

		expect(signedIn.status).toBe(200);
		const { user } = (await signedIn.json()) as { user: Record<string, unknown> };
		expect(user.id).toBe(accountId);
		expect(user).not.toHaveProperty('pendingVisitorId');
		expect(await accountRow(t, accountId)).toMatchObject({ pendingVisitorId: visitor.userId });
	});

	it('keeps the stored visitor of an account out of its session and user data', async () => {
		const t = harness();
		const email = 'ada@e2e.example.com';
		const { visitor, accountId } = await signUpFromVisitor(t, email);
		await storeVisitor(t, accountId, visitor.userId);

		const signedIn = await post(t, '/sign-in/email', { email, password: PASSWORD });
		const current = await t.fetch('/api/auth/get-session', {
			headers: { origin: SITE_URL, cookie: cookieOf(signedIn) }
		});
		const active = (await current.json()) as { user: { id: string }; session: { id: string } };
		const viewer = await t
			.withIdentity({ subject: accountId, sessionId: active.session.id })
			.query(api.users.viewer, {});

		const answers = [((await signedIn.json()) as { user: object }).user, active.user, viewer];
		for (const answer of answers) {
			expect(answer).toMatchObject({ email });
			expect(answer).not.toHaveProperty('pendingVisitorId');
		}
		expect(await accountRow(t, accountId)).toMatchObject({ pendingVisitorId: visitor.userId });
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

	const signUp = async (t: Harness, email: string, cookie?: string) => {
		vi.stubEnv('CAPABILITY_PROFILE', 'test');
		const response = await post(
			t,
			'/sign-up/email',
			{ email, password: PASSWORD, name: 'Ada' },
			cookie
		);
		expect(response.status).toBe(200);
		const { user } = (await response.json()) as { user: { id: string } };
		return { accountId: user.id, cookie: cookieOf(response) };
	};

	async function visitorWithThread(t: Harness) {
		const visitor = await visitorSession(t);
		const { threadId } = await visitor.caller.mutation(api.support.threads.createThread, {});
		return { ...visitor, threadId };
	}

	const ownerOf = async (t: Harness, threadId: string) =>
		(await threadRows(t)).find((row) => row.threadId === threadId)?.userId;

	const browser = (...cookies: string[]) => {
		const pairs = cookies.flatMap((cookie) => cookie.split('; '));
		return [...new Map(pairs.map((pair) => [pair.split('=')[0], pair])).values()].join('; ');
	};

	it('moves the threads of a visitor session that started after the sign-up', async () => {
		const t = harness();
		const email = 'ada@e2e.example.com';
		const signedUp = await signUp(t, email);
		const visitor = await visitorWithThread(t);

		const verified = await verify(
			t,
			email,
			signedUp.accountId,
			browser(signedUp.cookie, visitor.cookie)
		);

		expect(verified.status).toBe(200);
		expect(await ownerOf(t, visitor.threadId)).toBe(signedUp.accountId);
	});

	it('gives the account a chat that starts after the link', async () => {
		const t = harness();
		const email = 'ada@e2e.example.com';
		const signedUp = await signUp(t, email);

		const verified = await verify(t, email, signedUp.accountId, signedUp.cookie);

		const current = await t.fetch('/api/auth/get-session', {
			headers: { origin: SITE_URL, cookie: browser(signedUp.cookie, cookieOf(verified)) }
		});
		const { user, session: active } = (await current.json()) as {
			user: { id: string };
			session: { id: string };
		};
		const { threadId } = await t
			.withIdentity({ subject: user.id, sessionId: active.id })
			.mutation(api.support.threads.createThread, {});
		expect(await ownerOf(t, threadId)).toBe(signedUp.accountId);
	});

	it('reads the sign-up cookie under its exact name', async () => {
		const t = harness();
		const email = 'ada@e2e.example.com';
		const signedUp = await signUp(t, email);
		const visitor = await visitorWithThread(t);
		const renamed = signedUp.cookie.replace('__Host-', ' __Host-');

		await verify(t, email, signedUp.accountId, browser(visitor.cookie, renamed));

		expect(await ownerOf(t, visitor.threadId)).toBe(visitor.userId);
	});

	it('moves the threads of a visitor session that replaced the one at the sign-up', async () => {
		const t = harness();
		const email = 'ada@e2e.example.com';
		const before = await visitorSession(t);
		const signedUp = await signUp(t, email, before.cookie);
		const after = await visitorWithThread(t);

		await verify(t, email, signedUp.accountId, browser(signedUp.cookie, after.cookie));

		expect(await ownerOf(t, after.threadId)).toBe(signedUp.accountId);
	});

	it.each(['first@e2e.example.com', 'second@e2e.example.com'])(
		'moves the visitor threads to the account of %s after two sign-ups in one browser',
		async (opened) => {
			const t = harness();
			const first = await signUp(t, 'first@e2e.example.com');
			const second = await signUp(t, 'second@e2e.example.com', first.cookie);
			const visitor = await visitorWithThread(t);
			const { accountId } = opened.startsWith('first') ? first : second;

			await verify(t, opened, accountId, browser(first.cookie, second.cookie, visitor.cookie));

			expect(await ownerOf(t, visitor.threadId)).toBe(accountId);
		}
	);

	it('moves the visitor threads after a repeated sign-up with the same address', async () => {
		const t = harness();
		const email = 'ada@e2e.example.com';
		const first = await signUp(t, email);
		const repeated = await signUp(t, email, first.cookie);
		const visitor = await visitorWithThread(t);

		await verify(t, email, first.accountId, browser(first.cookie, repeated.cookie, visitor.cookie));

		expect(await ownerOf(t, visitor.threadId)).toBe(first.accountId);
	});

	it('answers a sign-up with a taken address with the same cookies as a new one', async () => {
		const t = harness();
		const email = 'ada@e2e.example.com';
		const cookieNames = ({ accountId, cookie }: { accountId: string; cookie: string }) =>
			cookie.split('; ').map((pair) => pair.split('=')[0]?.replace(accountId, '<id>'));

		const created = await signUp(t, email);
		const taken = await signUp(t, email);

		expect(taken.accountId).not.toBe(created.accountId);
		expect(cookieNames(created).join()).toContain('<id>');
		expect(cookieNames(taken)).toEqual(cookieNames(created));
	});

	it('moves the visitor threads when the visitor opens a resent verification link', async () => {
		vi.stubEnv('RESEND_API_KEY', 're_test');
		vi.stubEnv('AUTH_EMAIL', 'sender@example.com');
		vi.stubEnv('EMAIL_ASSET_URL', 'https://assets.example.com');
		const t = harness();
		const email = 'ada@example.com';
		const sent = vi.spyOn(resend, 'sendEmail').mockResolvedValue('email-id' as EmailId);
		const signedUp = await signUp(t, email);
		const visitor = await visitorWithThread(t);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		sent.mockClear();

		const resent = await post(
			t,
			'/sign-in/email',
			{ email, password: PASSWORD },
			browser(signedUp.cookie, visitor.cookie)
		);
		await t.finishAllScheduledFunctions(vi.runAllTimers);

		expect(resent.status).toBe(403);
		const mail = JSON.stringify(sent.mock.calls.map(([, options]) => options));
		const token = /verify-email\?token=([\w.-]+)/.exec(mail)?.[1];
		expect(token).toBeDefined();
		await t.fetch(`/api/auth/verify-email?token=${token}`, {
			headers: { origin: SITE_URL, cookie: browser(signedUp.cookie, visitor.cookie) }
		});
		expect(await ownerOf(t, visitor.threadId)).toBe(signedUp.accountId);
	});

	async function linkAfterSignIn(t: Harness, password: string, origin?: string) {
		const email = 'ada@e2e.example.com';
		const { accountId } = await signUp(t, email);
		const visitor = await visitorWithThread(t);
		const signedIn = await post(t, '/sign-in/email', { email, password }, visitor.cookie, origin);
		const cookie = browser(visitor.cookie, cookieOf(signedIn));
		const verified = await verify(t, email, accountId, cookie);
		expect(verified.status).toBe(200);
		const { code } = (await signedIn.json()) as { code: string };
		return {
			code,
			accountId,
			visitorId: visitor.userId,
			owner: await ownerOf(t, visitor.threadId)
		};
	}

	it('moves the visitor threads when the browser signed in before the link opens', async () => {
		const { code, owner, accountId } = await linkAfterSignIn(harness(), PASSWORD);

		expect(code).toBe('EMAIL_NOT_VERIFIED');
		expect(owner).toBe(accountId);
	});

	it.each([
		['with a wrong password', 'INVALID_EMAIL_OR_PASSWORD', 'wrong password', SITE_URL],
		['from another site', 'INVALID_ORIGIN', PASSWORD, 'https://evil.example'],
		[
			'from a neighbouring subdomain',
			'INVALID_ORIGIN',
			PASSWORD,
			`https://preview.${new URL(SITE_URL).host}`
		]
	])(
		'keeps the visitor threads when the sign-in before the link came %s',
		async (_, refusal, password, origin) => {
			const { code, owner, visitorId } = await linkAfterSignIn(harness(), password, origin);

			expect(code).toBe(refusal);
			expect(owner).toBe(visitorId);
		}
	);

	it('keeps the visitor threads when the link opens in another browser', async () => {
		const t = harness();
		const email = 'ada@e2e.example.com';
		const { accountId } = await signUp(t, email);
		const elsewhere = await visitorWithThread(t);

		const verified = await verify(t, email, accountId, elsewhere.cookie);

		expect(verified.status).toBe(200);
		expect(await ownerOf(t, elsewhere.threadId)).toBe(elsewhere.userId);
	});

	it.each([
		['a sign-up in another browser', false],
		['its own sign-up and one in another browser', true]
	])('keeps the threads of a visitor who chatted before %s', async (_, signsUpHere) => {
		const t = harness();
		const email = 'mallory@e2e.example.com';
		const visitor = await visitorWithThread(t);
		const own = signsUpHere ? await signUp(t, 'ada@e2e.example.com', visitor.cookie) : undefined;
		const other = await signUp(t, email);

		const verified = await verify(
			t,
			email,
			other.accountId,
			own ? browser(visitor.cookie, own.cookie) : visitor.cookie
		);

		expect(verified.status).toBe(200);
		expect(await ownerOf(t, visitor.threadId)).toBe(visitor.userId);
	});

	it('keeps the visitor threads when the browser signed up for another account', async () => {
		const t = harness();
		const own = await signUp(t, 'ada@e2e.example.com');
		const other = await signUp(t, 'mallory@e2e.example.com');
		const visitor = await visitorWithThread(t);

		const verified = await verify(
			t,
			'mallory@e2e.example.com',
			other.accountId,
			browser(own.cookie, visitor.cookie)
		);

		expect(verified.status).toBe(200);
		expect(await ownerOf(t, visitor.threadId)).toBe(visitor.userId);
	});

	it.each(['renamed', 'unsigned'])(
		'keeps the visitor threads when the sign-up cookie is %s',
		async (forgery) => {
			const t = harness();
			const email = 'mallory@e2e.example.com';
			const own = await signUp(t, 'ada@e2e.example.com');
			const other = await signUp(t, email);
			const visitor = await visitorWithThread(t);
			const cookieFor = ({ accountId, cookie }: { accountId: string; cookie: string }) => {
				const pair = cookie.split('; ').find((entry) => entry.split('=')[0]?.includes(accountId));
				const [name = '', value = ''] = pair?.split('=') ?? [];
				expect(value).toContain(accountId);
				return { name, value };
			};
			const { name } = cookieFor(other);
			const value = forgery === 'renamed' ? cookieFor(own).value : other.accountId;

			const verified = await verify(
				t,
				email,
				other.accountId,
				browser(`${name}=${value}`, visitor.cookie)
			);

			expect(verified.status).toBe(200);
			expect(await ownerOf(t, visitor.threadId)).toBe(visitor.userId);
		}
	);

	it('keeps the visitor threads when a neighbouring subdomain could have set the cookie', async () => {
		const t = harness();
		const email = 'mallory@e2e.example.com';
		const signedUp = await signUp(t, email);
		const visitor = await visitorWithThread(t);
		const planted = signedUp.cookie.replaceAll('__Host-', '');
		expect(planted).toContain(signedUp.accountId);

		const verified = await verify(t, email, signedUp.accountId, browser(planted, visitor.cookie));

		expect(verified.status).toBe(200);
		expect(await ownerOf(t, visitor.threadId)).toBe(visitor.userId);
	});

	it('moves the visitor threads on a site without HTTPS', async () => {
		vi.stubEnv('SITE_URL', 'http://visitor-session.test');
		const t = harness();
		const email = 'ada@e2e.example.com';
		const signedUp = await signUp(t, email);
		const visitor = await visitorWithThread(t);

		await verify(t, email, signedUp.accountId, browser(signedUp.cookie, visitor.cookie));

		expect(signedUp.cookie).not.toContain('__Host-');
		expect(await ownerOf(t, visitor.threadId)).toBe(signedUp.accountId);
	});

	it('keeps the visitor threads when the account closed after the sign-up', async () => {
		const t = harness();
		const email = 'ada@e2e.example.com';
		const signedUp = await signUp(t, email);
		const visitor = await visitorWithThread(t);
		await t.mutation(components.betterAuth.adapter.updateOne, {
			input: {
				model: 'user',
				where: [{ field: '_id', operator: 'eq', value: signedUp.accountId }],
				update: { closedAt: Date.now() }
			}
		});

		const verified = await verify(
			t,
			email,
			signedUp.accountId,
			browser(signedUp.cookie, visitor.cookie)
		);

		expect(verified.status).toBe(403);
		expect(await ownerOf(t, visitor.threadId)).toBe(visitor.userId);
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

	it('sends no auth mail to the placeholder address of a visitor', async () => {
		vi.stubEnv('RESEND_API_KEY', 're_test');
		vi.stubEnv('AUTH_EMAIL', 'sender@example.com');
		vi.stubEnv('EMAIL_ASSET_URL', 'https://assets.example.com');
		const sent = vi.spyOn(resend, 'sendEmail').mockResolvedValue('email-id' as EmailId);
		const t = harness();
		const visitor = await visitorSession(t);
		const { email } = (await t.query(components.betterAuth.adapter.findOne, {
			model: 'user',
			where: [{ field: '_id', value: visitor.userId }]
		})) as { email: string };

		const verification = await post(t, '/send-verification-email', { email }, visitor.cookie);
		const reset = await post(t, '/request-password-reset', { email, redirectTo: '/reset' });

		expect([verification.status, reset.status]).toEqual([200, 200]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(sent).not.toHaveBeenCalled();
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
