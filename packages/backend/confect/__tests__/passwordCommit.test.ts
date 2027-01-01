// @vitest-environment node
/// <reference types="vite/client" />
import { betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { hashPassword } from 'better-auth/crypto';
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { components, internal } from '../../convex/_generated/api';
import schema from '../../convex/schema';
import authSchema from '../../convex-components/betterAuth/schema';
import { createAuth, createAuthOptions } from '../authServer';
import { preloadComponent } from '../convexComponents.fixtures';
import { convexModules, preloadModules } from '../convexTest.modules';
import { SESSION_REVOCATION_BATCH } from '../account/sessionRevocation';

const SITE_URL = 'https://password-commit.test';
const EMAIL = 'ada@example.test';
const HOUR = 60 * 60 * 1000;
const TOKEN = 'reset-token-0123456789ab';
const NEW_PASSWORD = 'Second-Correct-Horse-9';

type Registered = { _handler: (ctx: unknown, args: { input: { model: string } }) => unknown };

let failCredentialWrites = false;

const failingCredentialWrite = (fn: Registered): Registered => ({
	...fn,
	_handler: (ctx, args) => {
		if (failCredentialWrites && args.input.model === 'account') {
			throw new Error('credential write failed');
		}
		return fn._handler(ctx, args);
	}
});

const betterAuthModules = await (async () => {
	const modules = await preloadModules(
		import.meta.glob('../../convex-components/betterAuth/**/*.ts')
	);
	const path = Object.keys(modules).find((key) => key.endsWith('/betterAuth/adapter.ts'))!;
	const adapter = (await modules[path]!()) as Record<string, Registered>;
	const patched = {
		...adapter,
		create: failingCredentialWrite(adapter.create!),
		updateMany: failingCredentialWrite(adapter.updateMany!)
	};
	return { ...modules, [path]: async () => patched };
})();
const rateLimiterComponent = await preloadComponent.rateLimiter();

const harness = () => {
	const t = convexTest(schema, convexModules);
	t.registerComponent('betterAuth', authSchema, betterAuthModules);
	rateLimiterComponent.register(t);
	return t;
};
type Harness = ReturnType<typeof harness>;

beforeEach(() => {
	failCredentialWrites = false;
	vi.stubEnv('SITE_URL', SITE_URL);
	vi.stubEnv('BETTER_AUTH_SECRET', 'password-commit-test-secret-value');
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

async function createUser(t: Harness, password: string | null) {
	const now = Date.now();
	const user = (await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'user',
			data: { name: 'Ada', email: EMAIL, emailVerified: true, createdAt: now, updatedAt: now }
		}
	})) as { _id: string };
	if (password !== null) {
		await t.mutation(components.betterAuth.adapter.create, {
			input: {
				model: 'account',
				data: {
					userId: user._id,
					providerId: 'credential',
					accountId: user._id,
					password,
					createdAt: now,
					updatedAt: now
				}
			}
		});
	}
	return user._id;
}

async function createSession(t: Harness, userId: string, createdAt = Date.now()) {
	const token = `session-${Math.random().toString(36).slice(2)}`;
	await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'session',
			data: {
				userId,
				token,
				expiresAt: createdAt + 7 * 24 * HOUR,
				createdAt,
				updatedAt: createdAt
			}
		}
	});
	return token;
}

async function createResetToken(t: Harness, userId: string) {
	const now = Date.now();
	await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'verification',
			data: {
				identifier: `reset-password:${TOKEN}`,
				value: userId,
				expiresAt: now + HOUR,
				createdAt: now,
				updatedAt: now
			}
		}
	});
}

async function rows(t: Harness, model: 'session' | 'account' | 'verification') {
	const result = await t.query(components.betterAuth.adapter.findMany, {
		model,
		paginationOpts: { cursor: null, numItems: 2 * SESSION_REVOCATION_BATCH }
	});
	return result.page as Array<{ token?: string; password?: string; identifier?: string }>;
}

const passwords = async (t: Harness) => (await rows(t, 'account')).map((row) => row.password);

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
	({
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: SITE_URL, ...headers },
		body: JSON.stringify(body)
	}) satisfies RequestInit;

async function reset(t: Harness, body: unknown) {
	const response = await t.fetch('/api/auth/reset-password', post('/reset-password', body));
	const text = await response.text();
	return { status: response.status, body: text && JSON.parse(text) };
}

async function signIn(t: Harness, password: string) {
	const response = await t.fetch(
		'/api/auth/sign-in/email',
		post('/sign-in/email', { email: EMAIL, password })
	);
	const cookie = response.headers
		.getSetCookie()
		.map((header) => header.split(';')[0])
		.join('; ');
	return { status: response.status, cookie };
}

async function coreReset(body: unknown) {
	const now = new Date();
	const auth = betterAuth({
		...createAuthOptions({} as never),
		database: memoryAdapter({
			user: [
				{
					id: 'user-1',
					name: 'Ada',
					email: EMAIL,
					emailVerified: true,
					createdAt: now,
					updatedAt: now
				}
			],
			session: [],
			account: [],
			oauthResource: [],
			verification: [
				{
					id: 'verification-1',
					identifier: `reset-password:${TOKEN}`,
					value: 'user-1',
					expiresAt: new Date(now.getTime() + HOUR),
					createdAt: now,
					updatedAt: now
				}
			]
		})
	});
	const response = await auth.handler(
		new Request(`${SITE_URL}/api/auth/reset-password`, post('/reset-password', body))
	);
	return { status: response.status, body: await response.json() };
}

describe('password reset', () => {
	it('keeps the link, the old password and the sessions when the credential write fails', async () => {
		const t = harness();
		const userId = await createUser(t, 'old-hash');
		await createSession(t, userId);
		await createSession(t, userId);
		await createResetToken(t, userId);
		vi.spyOn(console, 'error').mockImplementation(() => {});

		failCredentialWrites = true;
		const failed = await reset(t, { token: TOKEN, newPassword: NEW_PASSWORD });

		expect(failed.status).toBe(500);
		expect(await rows(t, 'verification')).toHaveLength(1);
		expect(await rows(t, 'session')).toHaveLength(2);
		expect(await passwords(t)).toEqual(['old-hash']);

		failCredentialWrites = false;
		expect(await reset(t, { token: TOKEN, newPassword: NEW_PASSWORD })).toEqual({
			status: 200,
			body: { status: true }
		});
		expect(await rows(t, 'verification')).toEqual([]);
		expect(await rows(t, 'session')).toEqual([]);
		expect(await passwords(t)).not.toEqual(['old-hash']);
		expect((await signIn(t, NEW_PASSWORD)).status).toBe(200);
	});

	it('creates the credential an OAuth-only account lacks', async () => {
		const t = harness();
		const userId = await createUser(t, null);
		await createResetToken(t, userId);

		expect((await reset(t, { token: TOKEN, newPassword: NEW_PASSWORD })).status).toBe(200);
		expect((await signIn(t, NEW_PASSWORD)).status).toBe(200);
	});

	it('calls onPasswordReset with the user and the request after the commit', async () => {
		const t = harness();
		const userId = await createUser(t, 'old-hash');
		await createResetToken(t, userId);
		const calls: Array<{ userId: string; email: string; password?: string; request: unknown }> = [];

		await t.run(async (ctx) => {
			const options = createAuth(ctx).options;
			const auth = betterAuth({
				...options,
				emailAndPassword: {
					...options.emailAndPassword,
					onPasswordReset: async ({ user }, request) => {
						calls.push({
							userId: user.id,
							email: user.email,
							password: (await passwords(t))[0],
							request
						});
					}
				}
			});
			const request = new Request(
				`${SITE_URL}/api/auth/reset-password`,
				post('/reset-password', { token: TOKEN, newPassword: NEW_PASSWORD })
			);
			expect((await auth.handler(request)).status).toBe(200);
			expect(calls).toEqual([
				{ userId, email: EMAIL, password: expect.any(String), request: expect.any(Request) }
			]);
		});
		expect(calls[0]?.password).not.toBe('old-hash');
	});

	it.each([
		['a valid request', { token: TOKEN, newPassword: NEW_PASSWORD }],
		['an unknown token', { token: 'unknown-token', newPassword: NEW_PASSWORD }],
		['no token', { newPassword: NEW_PASSWORD }],
		['a short password', { token: TOKEN, newPassword: 'short' }],
		['a long password', { token: TOKEN, newPassword: 'x'.repeat(257) }]
	])('answers %s like Better Auth', async (_case, body) => {
		const t = harness();
		await createResetToken(t, await createUser(t, 'old-hash'));

		expect(await reset(t, body)).toEqual(await coreReset(body));
	});

	it('answers a spent link like Better Auth', async () => {
		const t = harness();
		await createResetToken(t, await createUser(t, 'old-hash'));
		const body = { token: TOKEN, newPassword: NEW_PASSWORD };
		await reset(t, body);

		expect(await reset(t, body)).toEqual(await coreReset({ ...body, token: 'spent' }));
	});

	it('ends sessions beyond one batch in scheduled batches and keeps later sign-ins', async () => {
		vi.useFakeTimers();
		const t = harness();
		const userId = await createUser(t, 'old-hash');
		const createdAt = Date.now() - HOUR;
		await t.run(async (ctx) => {
			for (let index = 0; index < SESSION_REVOCATION_BATCH + 2; index++) {
				await ctx.runMutation(components.betterAuth.adapter.create, {
					input: {
						model: 'session',
						data: {
							userId,
							token: `old-${index}`,
							expiresAt: createdAt + 7 * 24 * HOUR,
							createdAt,
							updatedAt: createdAt
						}
					}
				});
			}
		});
		await createResetToken(t, userId);

		await t.mutation(internal.auth.completePasswordReset, {
			identifier: `reset-password:${TOKEN}`,
			passwordHash: 'new-hash'
		});
		expect(await rows(t, 'session')).toHaveLength(2);

		const later = await createSession(t, userId, Date.now() + 1000);
		await t.finishAllScheduledFunctions(vi.runAllTimers);

		expect((await rows(t, 'session')).map((session) => session.token)).toEqual([later]);
	}, 30_000);
});

describe('password change', () => {
	it('changes the password, ends the other sessions and signs the caller in again', async () => {
		const t = harness();
		const oldPassword = 'First-Correct-Horse-9';
		const userId = await createUser(t, await hashPassword(oldPassword));
		await createSession(t, userId);
		const { cookie } = await signIn(t, oldPassword);

		const response = await t.fetch(
			'/api/auth/change-password',
			post(
				'/change-password',
				{ currentPassword: oldPassword, newPassword: NEW_PASSWORD, revokeOtherSessions: true },
				{ cookie }
			)
		);
		const body = (await response.json()) as { token: string; user: { email: string } };

		expect(response.status).toBe(200);
		expect(body.user.email).toBe(EMAIL);
		expect((await rows(t, 'session')).map((session) => session.token)).toEqual([body.token]);
		expect(response.headers.getSetCookie().join()).toContain(body.token);
		expect((await signIn(t, oldPassword)).status).toBe(401);
		expect((await signIn(t, NEW_PASSWORD)).status).toBe(200);
	});

	it('refuses a change when a reset replaced the checked password first', async () => {
		const t = harness();
		const userId = await createUser(t, 'hash-after-reset');
		const sessionToken = await createSession(t, userId);

		const outcome = await t.mutation(internal.auth.commitPasswordChange, {
			sessionToken,
			verifiedHash: 'hash-before-reset',
			passwordHash: 'hash-of-change',
			rotateSession: { ipAddress: '', userAgent: '' }
		});

		expect(outcome).toEqual({ rejection: 'INVALID_PASSWORD' });
		expect(await passwords(t)).toEqual(['hash-after-reset']);
		expect((await rows(t, 'session')).map((session) => session.token)).toEqual([sessionToken]);
	});

	it('refuses a change when a reset ended the session first', async () => {
		const t = harness();
		await createUser(t, 'stored-hash');

		const outcome = await t.mutation(internal.auth.commitPasswordChange, {
			sessionToken: 'revoked-session',
			verifiedHash: 'stored-hash',
			passwordHash: 'hash-of-change',
			rotateSession: null
		});

		expect(outcome).toEqual({ rejection: 'UNAUTHORIZED' });
		expect(await passwords(t)).toEqual(['stored-hash']);
	});
});
