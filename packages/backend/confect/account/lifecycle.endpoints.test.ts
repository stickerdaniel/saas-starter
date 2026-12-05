// @vitest-environment node
import { createHash, randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components, internal } from '../../convex/_generated/api';
import { authComponent } from '../authServer';
import {
	HOUR,
	PASSWORD,
	RESOURCE,
	SITE_URL,
	closeAccount,
	createSession,
	createUser,
	harness,
	rawInsert,
	rawRows,
	stubAuthEnv,
	virtualAuthenticator,
	type Harness
} from './lifecycle.fixtures';

vi.hoisted(() => {
	process.env.AUTH_GITHUB_ID = 'closure-github-client';
	process.env.AUTH_GITHUB_SECRET = 'closure-github-secret';
});

const REDIRECT_URI = 'http://127.0.0.1:43111/callback';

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

const post = (body: unknown, cookie?: string, headers: Record<string, string> = {}) => ({
	method: 'POST',
	headers: {
		'content-type': 'application/json',
		origin: SITE_URL,
		...(cookie ? { cookie } : {}),
		...headers
	},
	body: JSON.stringify(body)
});

const form = (fields: Record<string, string>) => ({
	method: 'POST',
	headers: { 'content-type': 'application/x-www-form-urlencoded' },
	body: new URLSearchParams(fields).toString()
});

const cookiesOf = (response: Response, previous = '') =>
	[previous, ...response.headers.getSetCookie().map((header) => header.split(';')[0])]
		.filter(Boolean)
		.join('; ');

const answer = async (response: Response) => ({
	status: response.status,
	code: ((await response.json().catch(() => null)) as { code?: string } | null)?.code
});

const signIn = (t: Harness, email: string, password = PASSWORD) =>
	t.fetch('/api/auth/sign-in/email', post({ email, password }));

const cookieSession = async (t: Harness, email: string) => {
	const response = await signIn(t, email);
	expect(response.status).toBe(200);
	return cookiesOf(response);
};

const ban = (t: Harness, userId: string) =>
	t.mutation(components.betterAuth.adapter.updateOne, {
		input: {
			model: 'user',
			where: [{ field: '_id', operator: 'eq', value: userId }],
			update: { banned: true, banReason: 'spam', banExpires: Date.now() + 24 * HOUR }
		}
	});

const sessionRows = (t: Harness, userId: string) => rawRows(t, 'session', 'userId', userId);

describe('session resolution of a closed account', () => {
	it('returns no session by cookie or bearer and refuses a Convex token', async () => {
		const t = harness();
		const user = await createUser(t, { password: PASSWORD });
		const cookie = await cookieSession(t, user.email);
		const [session] = await sessionRows(t, user.id);
		const bearer = { authorization: `Bearer ${String(session?.token)}` };
		expect((await t.fetch('/api/auth/convex/token', { headers: { cookie } })).status).toBe(200);

		await closeAccount(t, user.id);

		const byCookie = await t.fetch('/api/auth/get-session', { headers: { cookie } });
		const byBearer = await t.fetch('/api/auth/get-session', { headers: bearer });
		expect(await byCookie.json()).toBeNull();
		expect(await byBearer.json()).toBeNull();
		expect((await t.fetch('/api/auth/convex/token', { headers: { cookie } })).status).toBe(401);
		expect((await t.fetch('/api/auth/convex/token', { headers: bearer })).status).toBe(401);
		expect(await sessionRows(t, user.id)).toHaveLength(1);
	});

	it('answers sign-out without error and leaves the retained row to cleanup', async () => {
		const t = harness();
		const user = await createUser(t, { password: PASSWORD });
		const cookie = await cookieSession(t, user.email);
		await closeAccount(t, user.id);
		const response = await t.fetch('/api/auth/sign-out', post({}, cookie));
		expect(response.status).toBe(200);
		expect(await sessionRows(t, user.id)).toHaveLength(1);
	});

	it('lets an admin revoke a closed account’s sessions, auditing the impersonation among them', async () => {
		const t = harness();
		const user = await createUser(t);
		const admin = await createUser(t, { role: 'admin' });
		const adminSession = await createSession(t, admin.id);
		await createSession(t, user.id);
		await createSession(t, user.id, { impersonatedBy: admin.id });
		await closeAccount(t, user.id);

		await t
			.withIdentity({ subject: admin.id, sessionId: adminSession.id })
			.mutation(api.admin.mutations.revokeUserSessions, { userId: user.id });

		expect(await sessionRows(t, user.id)).toEqual([]);
		const audit = await t.run((ctx) => ctx.db.query('adminAuditLogs').take(100));
		expect(audit.map((row) => row.action).sort()).toEqual(
			expect.arrayContaining(['revoke_sessions', 'stop_impersonation'])
		);
	});

	it('keeps an open account’s session refresh and expiry behavior', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		const t = harness();
		const user = await createUser(t, { password: PASSWORD });
		const cookie = await cookieSession(t, user.email);
		const [before] = await sessionRows(t, user.id);
		vi.setSystemTime(Date.now() + 2 * 24 * HOUR);
		const refreshed = await t.fetch('/api/auth/get-session', { headers: { cookie } });
		expect(await refreshed.json()).toMatchObject({ user: { id: user.id } });
		const [after] = await sessionRows(t, user.id);
		expect(Number(after?.expiresAt)).toBeGreaterThan(Number(before?.expiresAt));

		vi.setSystemTime(Date.now() + 30 * 24 * HOUR);
		const expired = await t.fetch('/api/auth/get-session', { headers: { cookie } });
		expect(await expired.json()).toBeNull();
		vi.useRealTimers();
	});
});

describe('sign-in answers', () => {
	type Setup = { verified: boolean; banned: boolean; closed: boolean };
	const account = async (t: Harness, setup: Setup) => {
		const user = await createUser(t, { password: PASSWORD, emailVerified: setup.verified });
		if (setup.banned) await ban(t, user.id);
		if (setup.closed) await closeAccount(t, user.id);
		return user;
	};

	it.each([
		[{ verified: true, banned: true, closed: false }, 'BANNED_USER'],
		[{ verified: true, banned: false, closed: true }, 'ACCOUNT_CLOSED'],
		[{ verified: true, banned: true, closed: true }, 'BANNED_USER'],
		[{ verified: false, banned: true, closed: false }, 'EMAIL_NOT_VERIFIED'],
		[{ verified: false, banned: false, closed: true }, 'ACCOUNT_CLOSED'],
		[{ verified: false, banned: true, closed: true }, 'ACCOUNT_CLOSED']
	])('password sign-in of %o answers %s', async (setup, code) => {
		const t = harness();
		const user = await account(t, setup);
		expect(await answer(await signIn(t, user.email))).toEqual({ status: 403, code });
		expect(await sessionRows(t, user.id)).toEqual([]);
	});

	it('matches the closure of an unverified account whatever the address casing', async () => {
		const t = harness();
		const user = await account(t, { verified: false, banned: false, closed: true });
		expect(await answer(await signIn(t, user.email.toUpperCase()))).toEqual({
			status: 403,
			code: 'ACCOUNT_CLOSED'
		});
	});

	it('answers a wrong password the same for open and closed accounts', async () => {
		const t = harness();
		const open = await account(t, { verified: false, banned: false, closed: false });
		const closed = await account(t, { verified: false, banned: false, closed: true });
		const wrong = { status: 401, code: 'INVALID_EMAIL_OR_PASSWORD' };
		expect(await answer(await signIn(t, open.email, 'Wrong-Password-123'))).toEqual(wrong);
		expect(await answer(await signIn(t, closed.email, 'Wrong-Password-123'))).toEqual(wrong);
	});

	describe('social callback', () => {
		const githubIdentity = (user: { email: string }, githubId: number) => {
			const original = globalThis.fetch;
			return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
				const url =
					typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
				if (url.startsWith('https://github.com/login/oauth/access_token')) {
					return Response.json({
						access_token: 'gho_closure',
						token_type: 'bearer',
						scope: 'user:email'
					});
				}
				if (url === 'https://api.github.com/user') {
					return Response.json({
						id: githubId,
						login: 'ada',
						name: 'Ada',
						email: user.email,
						avatar_url: null
					});
				}
				if (url === 'https://api.github.com/user/emails') {
					return Response.json([{ email: user.email, primary: true, verified: true }]);
				}
				return await original(input, init);
			});
		};

		const callback = async (t: Harness) => {
			const start = await t.fetch(
				'/api/auth/sign-in/social',
				post({
					provider: 'github',
					callbackURL: `${SITE_URL}/app`,
					errorCallbackURL: `${SITE_URL}/signin`
				})
			);
			expect(start.status).toBe(200);
			const { url } = (await start.json()) as { url: string };
			const state = new URL(url).searchParams.get('state') ?? '';
			const response = await t.fetch(`/api/auth/callback/github?code=closure-code&state=${state}`, {
				headers: { cookie: cookiesOf(start) }
			});
			const location = new URL(response.headers.get('location') ?? '', SITE_URL);
			return location.searchParams.get('error') ?? 'signed-in';
		};

		const linked = async (t: Harness, setup: Setup) => {
			const user = await account(t, { ...setup, closed: false });
			await rawInsert(t, 'account', {
				userId: user.id,
				providerId: 'github',
				accountId: '4242',
				createdAt: Date.now(),
				updatedAt: Date.now()
			});
			if (setup.closed) await closeAccount(t, user.id);
			return user;
		};

		it.each([
			[{ verified: true, banned: true, closed: false }, 'BANNED_USER'],
			[{ verified: true, banned: false, closed: true }, 'ACCOUNT_CLOSED'],
			[{ verified: true, banned: true, closed: true }, 'ACCOUNT_CLOSED']
		])('of a linked identity with %o answers %s', async (setup, code) => {
			const t = harness();
			const user = await linked(t, setup);
			const accountsBefore = await rawRows(t, 'account', 'userId', user.id);
			githubIdentity(user, 4242);
			expect(await callback(t)).toBe(code);
			expect(await sessionRows(t, user.id)).toEqual([]);
			if (setup.closed)
				expect(await rawRows(t, 'account', 'userId', user.id)).toEqual(accountsBefore);
		});

		it('keeps the linking policy’s answer for an identity it refuses to link', async () => {
			const t = harness();
			const user = await account(t, { verified: false, banned: false, closed: true });
			githubIdentity(user, 5151);
			expect(await callback(t)).toBe('account_not_linked');
			expect(await rawRows(t, 'account', 'userId', user.id)).toHaveLength(1);
		});
	});

	describe('passkey', () => {
		const passkeySignIn = async (
			t: Harness,
			authenticator: ReturnType<typeof virtualAuthenticator>
		) => {
			const options = await t.fetch('/api/auth/passkey/generate-authenticate-options', {
				headers: { origin: SITE_URL }
			});
			const { challenge } = (await options.json()) as { challenge: string };
			return await t.fetch(
				'/api/auth/passkey/verify-authentication',
				post({ response: authenticator.authenticate(challenge) }, cookiesOf(options))
			);
		};

		it.each([
			[{ verified: true, banned: false, closed: false }, 200],
			[{ verified: true, banned: true, closed: false }, 'BANNED_USER'],
			[{ verified: true, banned: false, closed: true }, 'ACCOUNT_CLOSED'],
			[{ verified: true, banned: true, closed: true }, 'BANNED_USER']
		])('of %o answers %s', async (setup, expected) => {
			const t = harness();
			const user = await account(t, { ...setup, closed: false });
			const authenticator = virtualAuthenticator();
			await rawInsert(t, 'passkey', authenticator.storedPasskey(user.id));
			if (setup.closed) await closeAccount(t, user.id);
			const response = await passkeySignIn(t, authenticator);
			if (expected === 200) {
				expect(response.status).toBe(200);
				expect(await sessionRows(t, user.id)).toHaveLength(1);
			} else {
				expect(await answer(response)).toEqual({ status: 403, code: expected });
				expect(await sessionRows(t, user.id)).toEqual([]);
			}
		});

		it('refuses a registration admitted before the closure with the closure code and stores nothing', async () => {
			const t = harness();
			const user = await createUser(t, { password: PASSWORD });
			const cookie = await cookieSession(t, user.email);
			const options = await t.fetch('/api/auth/passkey/generate-register-options', {
				headers: { cookie, origin: SITE_URL }
			});
			expect(options.status).toBe(200);
			const { challenge } = (await options.json()) as { challenge: string };
			const sessionsBefore = await sessionRows(t, user.id);

			const createAdapter = authComponent.adapter.bind(authComponent);
			vi.spyOn(authComponent, 'adapter').mockImplementation((ctx) => {
				const create = createAdapter(ctx);
				return (adapterOptions) => {
					const adapter = create(adapterOptions);
					return {
						...adapter,
						consumeOne: async <T>(input: Parameters<typeof adapter.consumeOne>[0]) => {
							const consumed = await adapter.consumeOne<T>(input);
							if (input.model === 'verification' && 'runMutation' in ctx) {
								await ctx.runMutation(components.betterAuth.adapter.updateOne, {
									input: {
										model: 'user',
										where: [{ field: '_id', operator: 'eq', value: user.id }],
										update: { closedAt: Date.now() }
									}
								});
							}
							return consumed;
						}
					};
				};
			});

			const response = await t.fetch(
				'/api/auth/passkey/verify-registration',
				post(
					{ response: virtualAuthenticator().register(challenge), createSession: true },
					cookiesOf(options, cookie)
				)
			);
			expect(await answer(response)).toEqual({ status: 403, code: 'ACCOUNT_CLOSED' });
			expect(await rawRows(t, 'passkey', 'userId', user.id)).toEqual([]);
			expect(await sessionRows(t, user.id)).toEqual(sessionsBefore);
		});
	});
});

type Client = { clientId: string; clientSecret: string };
type Tokens = { access_token: string; refresh_token: string };

const tokenRequest = async (t: Harness, fields: Record<string, string>) => {
	const response = await t.fetch('/api/auth/oauth2/token', form(fields));
	return { status: response.status, body: (await response.json()) as Tokens & { error?: string } };
};

async function register(t: Harness): Promise<Client> {
	const response = await t.fetch(
		'/api/auth/oauth2/register',
		post({
			client_name: 'Closure client',
			redirect_uris: [REDIRECT_URI],
			token_endpoint_auth_method: 'client_secret_post',
			grant_types: ['authorization_code', 'refresh_token'],
			response_types: ['code']
		})
	);
	expect(response.status).toBe(201);
	const { client_id, client_secret } = (await response.json()) as {
		client_id: string;
		client_secret: string;
	};
	return { clientId: client_id, clientSecret: client_secret };
}

/** Runs authorize and consent with the session cookie and returns the code and its verifier. */
async function authorizationCode(t: Harness, client: Client, cookie: string) {
	const verifier = randomBytes(48).toString('base64url');
	const query = new URLSearchParams({
		response_type: 'code',
		client_id: client.clientId,
		redirect_uri: REDIRECT_URI,
		state: 'state',
		scope: 'mcp:read mcp:write offline_access',
		resource: RESOURCE,
		code_challenge: createHash('sha256').update(verifier).digest('base64url'),
		code_challenge_method: 'S256'
	});
	const authorize = await t.fetch(`/api/auth/oauth2/authorize?${query}`, { headers: { cookie } });
	const consentUrl =
		authorize.headers.get('location') ?? ((await authorize.json()) as { url: string }).url;
	const oauthQuery = new URL(consentUrl, SITE_URL).search.slice(1);
	const consent = await t.fetch(
		'/api/auth/oauth2/consent',
		post({ accept: true, oauth_query: oauthQuery }, cookie)
	);
	expect(consent.status).toBe(200);
	const code = new URL(((await consent.json()) as { url: string }).url).searchParams.get('code');
	return { code: code ?? '', verifier, oauthQuery };
}

const exchange = (t: Harness, client: Client, grant: { code: string; verifier: string }) =>
	tokenRequest(t, {
		grant_type: 'authorization_code',
		code: grant.code,
		redirect_uri: REDIRECT_URI,
		client_id: client.clientId,
		client_secret: client.clientSecret,
		code_verifier: grant.verifier,
		resource: RESOURCE
	});

const refresh = (t: Harness, client: Client, refreshToken: string) =>
	tokenRequest(t, {
		grant_type: 'refresh_token',
		refresh_token: refreshToken,
		client_id: client.clientId,
		client_secret: client.clientSecret,
		resource: RESOURCE
	});

const introspect = async (t: Harness, client: Client, token: string) => {
	const response = await t.fetch(
		'/api/auth/oauth2/introspect',
		form({ token, client_id: client.clientId, client_secret: client.clientSecret })
	);
	return ((await response.json()) as { active: boolean }).active;
};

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

/**
 * An open user's offline grant whose session is gone: an `offline_access`
 * refresh token and an access token minted from it without a session id.
 */
async function offlineGrant(t: Harness) {
	const user = await createUser(t, { password: PASSWORD });
	const client = await register(t);
	const granted = await exchange(
		t,
		client,
		await authorizationCode(t, client, await cookieSession(t, user.email))
	);
	expect(granted.status).toBe(200);
	await t.mutation(components.betterAuth.adapter.deleteMany, {
		input: { model: 'session', where: [{ field: 'userId', operator: 'eq', value: user.id }] },
		paginationOpts: { cursor: null, numItems: 10 }
	});
	const offline = await refresh(t, client, granted.body.refresh_token);
	expect(offline.status).toBe(200);
	const access = await rawRows(t, 'oauthAccessToken', 'userId', user.id);
	expect(access.some((row) => row.sessionId === null || row.sessionId === undefined)).toBe(true);
	return { user, client, tokens: offline.body };
}

describe('OAuth authority of a closed account', () => {
	it('reports retained tokens inactive and refuses their refresh', async () => {
		const t = harness();
		const { user, client, tokens } = await offlineGrant(t);
		expect(await introspect(t, client, tokens.access_token)).toBe(true);
		expect(await introspect(t, client, tokens.refresh_token)).toBe(true);
		expect(await mcpStatus(t, tokens.access_token)).not.toBe(401);

		await closeAccount(t, user.id);

		expect(await introspect(t, client, tokens.access_token)).toBe(false);
		expect(await introspect(t, client, tokens.refresh_token)).toBe(false);
		const refused = await refresh(t, client, tokens.refresh_token);
		expect(refused.status).toBe(400);
		expect(refused.body.error).toBe('invalid_grant');
	});

	it('refuses the MCP endpoint', async () => {
		const t = harness();
		const { user, tokens } = await offlineGrant(t);
		await closeAccount(t, user.id);
		expect(await mcpStatus(t, tokens.access_token)).toBe(401);
	});

	it('answers revocation as for an unknown token and leaves the row to cleanup', async () => {
		const t = harness();
		const { user, client, tokens } = await offlineGrant(t);
		await closeAccount(t, user.id);
		const before = await rawRows(t, 'oauthRefreshToken', 'userId', user.id);
		const revoke = async (token: string) => {
			const response = await t.fetch(
				'/api/auth/oauth2/revoke',
				form({ token, client_id: client.clientId, client_secret: client.clientSecret })
			);
			return { status: response.status, body: await response.text() };
		};
		expect(await revoke(tokens.refresh_token)).toEqual(await revoke(`${tokens.refresh_token}x`));
		expect(await rawRows(t, 'oauthRefreshToken', 'userId', user.id)).toEqual(before);
	});

	it('records no connection use', async () => {
		const t = harness();
		const { user, client } = await offlineGrant(t);
		await closeAccount(t, user.id);
		await t.mutation(internal.oauth.connections.recordUse, {
			userId: user.id,
			clientId: client.clientId,
			grant: '0',
			at: Date.now()
		});
		expect(await t.run((ctx) => ctx.db.query('oauthConnectionUses').take(100))).toEqual([]);
	});

	it('refuses authorize, consent and code exchange with a retained session', async () => {
		const t = harness();
		const user = await createUser(t, { password: PASSWORD });
		const client = await register(t);
		const cookie = await cookieSession(t, user.email);
		const issued = await authorizationCode(t, client, cookie);
		await closeAccount(t, user.id);

		const exchanged = await exchange(t, client, issued);
		expect(exchanged.status).toBe(400);
		const consent = await t.fetch(
			'/api/auth/oauth2/consent',
			post({ accept: true, oauth_query: issued.oauthQuery }, cookie)
		);
		expect(consent.status).toBe(401);
		const authorize = await t.fetch(`/api/auth/oauth2/authorize?${issued.oauthQuery}`, {
			headers: { cookie }
		});
		const target =
			authorize.headers.get('location') ?? ((await authorize.json()) as { url: string }).url;
		expect(new URL(target, SITE_URL).pathname).toBe('/signin');
		expect(await rawRows(t, 'oauthAccessToken', 'userId', user.id)).toEqual([]);
		expect(await rawRows(t, 'oauthRefreshToken', 'userId', user.id)).toEqual([]);
	});

	it('keeps an open account’s grant working', async () => {
		const t = harness();
		const { client, tokens } = await offlineGrant(t);
		expect(await introspect(t, client, tokens.access_token)).toBe(true);
		expect(await mcpStatus(t, tokens.access_token)).not.toBe(401);
		expect((await refresh(t, client, tokens.refresh_token)).status).toBe(200);
	});
});

describe('account writes through a retained session', () => {
	it('refuses a password change without rotation and leaves the credential', async () => {
		const t = harness();
		const user = await createUser(t, { password: PASSWORD });
		const session = await createSession(t, user.id);
		const [credential] = await rawRows(t, 'account', 'userId', user.id);
		await closeAccount(t, user.id);
		const outcome = await t.mutation(internal.auth.commitPasswordChange, {
			sessionToken: session.token,
			verifiedHash: String(credential?.password),
			passwordHash: 'replaced',
			rotateSession: null
		});
		expect(outcome).toEqual({ rejection: 'UNAUTHORIZED' });
		expect(await rawRows(t, 'account', 'userId', user.id)).toEqual([credential]);
	});

	it('moves no visitor support data to a closed account', async () => {
		const t = harness();
		const user = await createUser(t);
		const visitor = await t.mutation(components.betterAuth.adapter.create, {
			input: {
				model: 'user',
				data: {
					name: 'Visitor',
					email: 'visitor@closure.test',
					emailVerified: false,
					isAnonymous: true,
					createdAt: Date.now(),
					updatedAt: Date.now()
				}
			}
		});
		const visitorId = (visitor as { _id: string })._id;
		await t.run((ctx) =>
			ctx.db.insert('supportThreads', {
				threadId: 'visitor-thread',
				userId: visitorId,
				status: 'open',
				createdAt: Date.now(),
				updatedAt: Date.now()
			})
		);
		await closeAccount(t, user.id);
		expect(
			await t.mutation(internal.support.migration.linkVisitor, { visitorId, accountId: user.id })
		).toEqual({ migratedCount: 0 });
		const [thread] = await t.run((ctx) => ctx.db.query('supportThreads').take(100));
		expect(thread?.userId).toBe(visitorId);
	});
});

describe('mailbox links of a closed account', () => {
	const signedLink = async (email: string, change?: { requestType?: string; userId: string }) => {
		const { createEmailVerificationToken } = await import('better-auth/api');
		return await createEmailVerificationToken(
			'closure-test-secret-closure-test-secret',
			email,
			change ? 'changed@closure.test' : undefined,
			3600,
			change
		);
	};

	it.each([
		['the plain branch', undefined],
		['a change-email verification token', 'change-email-verification'],
		['a legacy change-email token', null]
	] as const)('leave email and emailVerified unchanged on %s', async (_branch, requestType) => {
		const t = harness();
		const user = await createUser(t, {
			password: PASSWORD,
			emailVerified: requestType !== undefined
		});
		await closeAccount(t, user.id);
		const [before] = await rawRows(t, 'user', '_id', user.id);
		const token = await signedLink(
			user.email,
			requestType === undefined
				? undefined
				: { userId: user.id, ...(requestType ? { requestType } : {}) }
		);
		await t.fetch(`/api/auth/verify-email?token=${token}`, { headers: { origin: SITE_URL } });
		const [after] = await rawRows(t, 'user', '_id', user.id);
		expect({ email: after?.email, emailVerified: after?.emailVerified }).toEqual({
			email: before?.email,
			emailVerified: before?.emailVerified
		});
		expect(await sessionRows(t, user.id)).toEqual([]);
	});
});
