// @vitest-environment node
/// <reference types="vite/client" />
import { createHash, randomBytes } from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { components, internal } from '../../convex/_generated/api';
import schema from '../../convex/schema';
import authSchema from '../../convex-components/betterAuth/schema';
import { preloadComponent } from '../convexComponents.fixtures';
import { convexModules, preloadModules } from '../convexTest.modules';
import { OAUTH_TOKEN_BATCH } from '../account/sessionRevocation';

const SITE_URL = 'https://oauth-revocation.test';
const CONVEX_SITE_URL = 'https://oauth-revocation-backend.test';
const RESOURCE = `${CONVEX_SITE_URL}/mcp`;
const REDIRECT_URI = 'http://127.0.0.1:43111/callback';
const EMAIL = 'ada@example.test';
const PASSWORD = 'First-Correct-Horse-9';
const NEW_PASSWORD = 'Second-Correct-Horse-9';
const HOUR = 60 * 60 * 1000;

const betterAuthModules = await preloadModules(
	import.meta.glob('../../convex-components/betterAuth/**/*.ts')
);
const rateLimiterComponent = await preloadComponent.rateLimiter();

const harness = () => {
	const t = convexTest(schema, convexModules);
	t.registerComponent('betterAuth', authSchema, betterAuthModules);
	rateLimiterComponent.register(t);
	return t;
};
type Harness = ReturnType<typeof harness>;

beforeEach(() => {
	vi.stubEnv('SITE_URL', SITE_URL);
	vi.stubEnv('CONVEX_SITE_URL', CONVEX_SITE_URL);
	vi.stubEnv('BETTER_AUTH_SECRET', 'oauth-revocation-test-secret-value');
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

const json = (body: unknown, cookie?: string) => ({
	method: 'POST',
	headers: {
		'content-type': 'application/json',
		origin: SITE_URL,
		...(cookie === undefined ? {} : { cookie })
	},
	body: JSON.stringify(body)
});

const form = (fields: Record<string, string>) => ({
	method: 'POST',
	headers: { 'content-type': 'application/x-www-form-urlencoded' },
	body: new URLSearchParams(fields).toString()
});

async function createUser(t: Harness) {
	const now = Date.now();
	const user = (await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'user',
			data: { name: 'Ada', email: EMAIL, emailVerified: true, createdAt: now, updatedAt: now }
		}
	})) as { _id: string };
	await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'account',
			data: {
				userId: user._id,
				providerId: 'credential',
				accountId: user._id,
				password: await hashPassword(PASSWORD),
				createdAt: now,
				updatedAt: now
			}
		}
	});
	return user._id;
}

async function signIn(t: Harness, password = PASSWORD) {
	const response = await t.fetch('/api/auth/sign-in/email', json({ email: EMAIL, password }));
	expect(response.status).toBe(200);
	return response.headers
		.getSetCookie()
		.map((header) => header.split(';')[0])
		.join('; ');
}

type Tokens = { access_token: string; refresh_token: string; scope: string };

async function tokenRequest(t: Harness, fields: Record<string, string>) {
	const response = await t.fetch('/api/auth/oauth2/token', form(fields));
	return { status: response.status, body: (await response.json()) as Tokens };
}

/** Registers a public client and runs one authorization with the signed-in session. */
async function connect(t: Harness, cookie: string) {
	const registration = await t.fetch(
		'/api/auth/oauth2/register',
		json({
			client_name: 'Revocation client',
			redirect_uris: [REDIRECT_URI],
			token_endpoint_auth_method: 'none',
			grant_types: ['authorization_code', 'refresh_token'],
			response_types: ['code']
		})
	);
	expect(registration.status).toBe(201);
	const { client_id: clientId } = (await registration.json()) as { client_id: string };

	const verifier = randomBytes(48).toString('base64url');
	const query = new URLSearchParams({
		response_type: 'code',
		client_id: clientId,
		redirect_uri: REDIRECT_URI,
		state: 'state',
		scope: 'mcp:read mcp:write offline_access',
		resource: RESOURCE,
		code_challenge: createHash('sha256').update(verifier).digest('base64url'),
		code_challenge_method: 'S256'
	});
	const authorize = await t.fetch(`/api/auth/oauth2/authorize?${query}`, {
		headers: { cookie }
	});
	const consentUrl =
		authorize.headers.get('location') ?? ((await authorize.json()) as { url: string }).url;
	const consent = await t.fetch(
		'/api/auth/oauth2/consent',
		json({ accept: true, oauth_query: new URL(consentUrl, SITE_URL).search.slice(1) }, cookie)
	);
	expect(consent.status).toBe(200);
	const code = new URL(((await consent.json()) as { url: string }).url).searchParams.get('code');
	const granted = await tokenRequest(t, {
		grant_type: 'authorization_code',
		code: code ?? '',
		redirect_uri: REDIRECT_URI,
		client_id: clientId,
		code_verifier: verifier,
		resource: RESOURCE
	});
	expect(granted.status).toBe(200);
	const narrowed = await tokenRequest(t, {
		grant_type: 'refresh_token',
		refresh_token: granted.body.refresh_token,
		client_id: clientId,
		scope: 'mcp:read mcp:write',
		resource: RESOURCE
	});
	expect(narrowed.status).toBe(200);
	expect(narrowed.body.refresh_token).toEqual(expect.any(String));
	return { clientId, tokens: narrowed.body };
}

const mcpStatus = async (t: Harness, accessToken: string) =>
	(
		await t.fetch('/mcp', {
			method: 'POST',
			headers: {
				authorization: `Bearer ${accessToken}`,
				'content-type': 'application/json',
				accept: 'application/json, text/event-stream',
				'mcp-protocol-version': '2025-06-18'
			},
			body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
		})
	).status;

const refresh = (t: Harness, clientId: string, refreshToken: string) =>
	tokenRequest(t, {
		grant_type: 'refresh_token',
		refresh_token: refreshToken,
		client_id: clientId,
		resource: RESOURCE
	});

const rejected = { status: 400, body: { error: 'invalid_grant' } };

async function resetPassword(t: Harness, userId: string) {
	const now = Date.now();
	await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'verification',
			data: {
				identifier: 'reset-password:oauth-revocation-token',
				value: userId,
				expiresAt: now + HOUR,
				createdAt: now,
				updatedAt: now
			}
		}
	});
	const response = await t.fetch(
		'/api/auth/reset-password',
		json({ token: 'oauth-revocation-token', newPassword: NEW_PASSWORD })
	);
	expect(response.status).toBe(200);
}

describe('OAuth tokens of ended sessions', { timeout: 60_000 }, () => {
	it('stop working after a password reset', async () => {
		const t = harness();
		const userId = await createUser(t);
		const { clientId, tokens } = await connect(t, await signIn(t));
		expect(await mcpStatus(t, tokens.access_token)).not.toBe(401);

		await resetPassword(t, userId);

		expect(await mcpStatus(t, tokens.access_token)).toBe(401);
		expect(await refresh(t, clientId, tokens.refresh_token)).toMatchObject(rejected);
	});

	it('stop working on the other device after a change that ends other sessions', async () => {
		const t = harness();
		await createUser(t);
		const other = await connect(t, await signIn(t));
		const caller = await signIn(t);

		const change = await t.fetch(
			'/api/auth/change-password',
			json(
				{ currentPassword: PASSWORD, newPassword: NEW_PASSWORD, revokeOtherSessions: true },
				caller
			)
		);
		expect(change.status).toBe(200);

		expect(await mcpStatus(t, other.tokens.access_token)).toBe(401);
		expect(await refresh(t, other.clientId, other.tokens.refresh_token)).toMatchObject(rejected);
		const rotated = change.headers
			.getSetCookie()
			.map((header) => header.split(';')[0])
			.join('; ');
		const session = await t.fetch('/api/auth/get-session', { headers: { cookie: rotated } });
		expect(((await session.json()) as { user: { email: string } } | null)?.user.email).toBe(EMAIL);
	});

	it('refuse a refresh once the session is gone, before a page revokes them', async () => {
		const t = harness();
		const userId = await createUser(t);
		const { clientId, tokens } = await connect(t, await signIn(t));

		await t.mutation(components.betterAuth.adapter.deleteMany, {
			input: { model: 'session', where: [{ field: 'userId', operator: 'eq', value: userId }] },
			paginationOpts: { cursor: null, numItems: 10 }
		});

		expect(await refresh(t, clientId, tokens.refresh_token)).toMatchObject(rejected);
	});

	it('revokes tokens beyond one batch in scheduled pages and keeps offline grants', async () => {
		vi.useFakeTimers();
		const t = harness();
		const userId = await createUser(t);
		const now = Date.now();
		const createSession = async (name: string, createdAt: number) =>
			(
				(await t.mutation(components.betterAuth.adapter.create, {
					input: {
						model: 'session',
						data: { userId, token: name, expiresAt: now + HOUR, createdAt, updatedAt: createdAt }
					}
				})) as { _id: string }
			)._id;
		const ended = [
			await createSession('ended-a', now - HOUR),
			await createSession('ended-b', now - HOUR),
			await createSession('ended-c', now - HOUR)
		];
		const live = await createSession('live', now + HOUR);
		const token = (sessionId: string) => ({
			clientId: 'client',
			userId,
			sessionId,
			expiresAt: now + HOUR
		});
		await t.run(async (ctx) => {
			for (let index = 0; index < OAUTH_TOKEN_BATCH + 2; index++) {
				await ctx.runMutation(components.betterAuth.adapter.create, {
					input: {
						model: 'oauthAccessToken',
						data: {
							...token(ended[index % ended.length]),
							token: `access-${index}`,
							scopes: ['mcp:read']
						}
					}
				});
			}
			await ctx.runMutation(components.betterAuth.adapter.create, {
				input: {
					model: 'oauthAccessToken',
					data: { ...token(live), token: 'live-access', scopes: ['mcp:read'] }
				}
			});
		});
		const offline = Array.from({ length: OAUTH_TOKEN_BATCH }, (_, index) => `offline-${index}`);
		await t.run(async (ctx) => {
			for (const name of [...offline, 'session-bound']) {
				await ctx.runMutation(components.betterAuth.adapter.create, {
					input: {
						model: 'oauthRefreshToken',
						data: {
							...token(ended[1]),
							token: name,
							scopes: name === 'session-bound' ? ['mcp:read'] : ['mcp:read', 'offline_access']
						}
					}
				});
			}
		});
		const unrevoked = async (model: 'oauthAccessToken' | 'oauthRefreshToken') =>
			(
				(
					await t.query(components.betterAuth.adapter.findMany, {
						model,
						where: [{ field: 'revoked', operator: 'eq', value: null }],
						paginationOpts: { cursor: null, numItems: 2 * OAUTH_TOKEN_BATCH }
					})
				).page as Array<{ token: string }>
			).map((row) => row.token);

		await t.mutation(internal.auth.revokeSessions, { userId, createdAtOrBefore: now });
		expect(await unrevoked('oauthAccessToken')).toHaveLength(3);
		expect(await unrevoked('oauthRefreshToken')).toContain('session-bound');

		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(await unrevoked('oauthAccessToken')).toEqual(['live-access']);
		expect((await unrevoked('oauthRefreshToken')).sort()).toEqual(offline.sort());
	});
});
