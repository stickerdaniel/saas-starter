// @vitest-environment node
import { createHash, randomBytes } from 'node:crypto';
import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components, internal } from '../../convex/_generated/api';
import { authComponent } from '../authServer';
import { appRateLimiter } from '../rateLimit';
import { REOPEN_COOLDOWN_MS } from './reopenCooldown';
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
	vi.unstubAllGlobals();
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

describe('closing an account through an impersonation session', () => {
	const refusal = (call: Promise<unknown>) =>
		call.then(
			(value) => ({ resolved: value }),
			(error: unknown) => (error instanceof ConvexError ? error.data : String(error))
		);

	it('refuses the session an admin impersonates with, also after its user became an admin', async () => {
		vi.stubEnv('CAPABILITY_PROFILE', 'local');
		vi.stubEnv('AUTUMN_SECRET_KEY', undefined);
		const t = harness();
		const impersonator = await createUser(t, { role: 'admin', password: PASSWORD });
		const impersonated = await createUser(t);
		const promoter = await createUser(t, { role: 'admin' });
		const target = await createUser(t);
		const started = await t.fetch(
			'/api/auth/admin/impersonate-user',
			post({ userId: impersonated.id }, await cookieSession(t, impersonator.email))
		);
		expect(started.status).toBe(200);
		const [session] = (await sessionRows(t, impersonated.id)).filter(
			(row) => row.impersonatedBy === impersonator.id
		);
		const caller = t.withIdentity({ subject: impersonated.id, sessionId: session!._id });
		const billing = vi.fn<typeof fetch>(async () => new Response('{}', { status: 404 }));
		vi.stubEnv('AUTUMN_SECRET_KEY', 'am_sk_test_closure');
		vi.stubGlobal('fetch', billing);
		const close = () =>
			refusal(caller.action(api.account.closure.closeAccount, { userId: target.id }));
		expect(await close()).toEqual({ code: 'ADMIN_ACCESS_REQUIRED' });

		const promoterSession = await createSession(t, promoter.id);
		await t
			.withIdentity({ subject: promoter.id, sessionId: promoterSession.id })
			.mutation(api.admin.mutations.setUserRole, { userId: impersonated.id, role: 'admin' });
		expect((await rawRows(t, 'user', '_id', impersonated.id))[0]?.role).toBe('admin');
		expect(await sessionRows(t, impersonated.id)).toContainEqual(
			expect.objectContaining({ _id: session!._id, impersonatedBy: impersonator.id })
		);

		expect(await close()).toEqual({ code: 'ADMIN_IMPERSONATION_NOT_ALLOWED' });
		expect(
			await refusal(caller.mutation(internal.account.closure.commit, { userId: target.id }))
		).toEqual({ code: 'ADMIN_IMPERSONATION_NOT_ALLOWED' });
		expect(billing).not.toHaveBeenCalled();
		expect(
			await t.run(
				async (ctx) =>
					(await appRateLimiter.getValue(ctx, 'closeAccount', { key: impersonated.id })).value
			)
		).toBe(5);
		expect((await rawRows(t, 'user', '_id', target.id))[0]?.closedAt ?? null).toBeNull();
		expect(
			await t.run((ctx) =>
				ctx.db
					.query('oauthGrantEpochs')
					.withIndex('by_userId', (q) => q.eq('userId', target.id))
					.unique()
			)
		).toBeNull();
		const jobs = await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect());
		expect(jobs.map((job) => job.name)).not.toContain('account/closure:continueCleanup');
		const audit = await t.run((ctx) => ctx.db.query('adminAuditLogs').take(100));
		expect(audit.filter((row) => row.action === 'close_account')).toEqual([]);
	});
});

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

	it('resolves an impersonation session over HTTP only while the admin is open', async () => {
		const t = harness();
		const target = await createUser(t);
		const admin = await createUser(t, { role: 'admin' });
		const impersonation = await createSession(t, target.id, { impersonatedBy: admin.id });
		const resolve = async () =>
			await (
				await t.fetch('/api/auth/get-session', {
					headers: { authorization: `Bearer ${impersonation.token}` }
				})
			).json();
		expect(await resolve()).toMatchObject({ user: { id: target.id } });
		await closeAccount(t, admin.id);
		expect(await resolve()).toBeNull();
		expect(await sessionRows(t, target.id)).toHaveLength(1);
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

const MCP_REVISION = '2026-07-28';

const mcpToolsList = async (t: Harness, accessToken: string) => {
	const response = await t.fetch('/mcp', {
		method: 'POST',
		headers: {
			authorization: `Bearer ${accessToken}`,
			'content-type': 'application/json',
			accept: 'application/json, text/event-stream',
			'mcp-protocol-version': MCP_REVISION,
			'mcp-method': 'tools/list'
		},
		body: JSON.stringify({
			jsonrpc: '2.0',
			id: 1,
			method: 'tools/list',
			params: {
				_meta: {
					'io.modelcontextprotocol/protocolVersion': MCP_REVISION,
					'io.modelcontextprotocol/clientCapabilities': {}
				}
			}
		})
	});
	return { status: response.status, listsTools: (await response.text()).includes('"tools":[') };
};

const MCP_TOOLS = { status: 200, listsTools: true };
const MCP_REFUSED = { status: 401, listsTools: false };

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
		expect(await mcpToolsList(t, tokens.access_token)).toEqual(MCP_TOOLS);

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
		expect(await mcpToolsList(t, tokens.access_token)).toEqual(MCP_REFUSED);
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
		expect(await mcpToolsList(t, tokens.access_token)).toEqual(MCP_TOOLS);
		expect((await refresh(t, client, tokens.refresh_token)).status).toBe(200);
	});

	it('keeps a client credentials token active', async () => {
		const t = harness();
		const client = await register(t);
		await t.mutation(components.betterAuth.adapter.updateOne, {
			input: {
				model: 'oauthClient',
				where: [{ field: 'clientId', operator: 'eq', value: client.clientId }],
				update: {
					grantTypes: ['authorization_code', 'refresh_token', 'client_credentials'],
					clientCredentialsScopes: ['mcp:read']
				}
			}
		});
		const issued = await tokenRequest(t, {
			grant_type: 'client_credentials',
			client_id: client.clientId,
			client_secret: client.clientSecret,
			scope: 'mcp:read',
			resource: RESOURCE
		});
		expect(issued.status).toBe(200);
		const [row] = await rawRows(t, 'oauthAccessToken', 'clientId', client.clientId);
		expect(row?.userId ?? null).toBeNull();
		expect(await introspect(t, client, issued.body.access_token)).toBe(true);
	});

	it('refuses to continue an authorization with a retained session', async () => {
		const t = harness();
		const user = await createUser(t, { password: PASSWORD });
		const client = await register(t);
		const cookie = await cookieSession(t, user.email);
		const { oauthQuery } = await authorizationCode(t, client, cookie);
		const resume = () =>
			t.fetch(
				'/api/auth/oauth2/continue',
				post({ postLogin: true, oauth_query: oauthQuery }, cookie)
			);
		expect((await resume()).status).toBe(200);
		await closeAccount(t, user.id);
		expect(await answer(await resume())).toEqual({ status: 401, code: 'UNAUTHORIZED' });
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
});

describe('visitor history and a closed account', () => {
	const LATE_WRITE_WINDOW = 30 * 60 * 1000;
	const DAY = 24 * HOUR;

	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	const createVisitor = async (t: Harness) =>
		(
			(await t.mutation(components.betterAuth.adapter.create, {
				input: {
					model: 'user',
					data: {
						name: 'Anonymous',
						email: `${crypto.randomUUID()}@visitor.closure.test`,
						emailVerified: false,
						isAnonymous: true,
						createdAt: Date.now(),
						updatedAt: Date.now()
					}
				}
			})) as { _id: string }
		)._id;

	const recordHistory = (t: Harness, ownerId: string, fileId: string) =>
		t.run(async (ctx) => {
			const { _id: threadId } = await ctx.runMutation(components.agent.threads.createThread, {
				userId: ownerId
			});
			await ctx.db.insert('supportThreads', {
				threadId,
				userId: ownerId,
				status: 'open',
				createdAt: Date.now(),
				updatedAt: Date.now()
			});
			await ctx.db.insert('fileOwners', { fileId, ownerId });
			return threadId;
		});

	const history = (t: Harness, ownerId: string) =>
		t.run(async (ctx) => ({
			files: (
				await ctx.db
					.query('fileOwners')
					.withIndex('by_ownerId', (q) => q.eq('ownerId', ownerId))
					.take(100)
			)
				.map((row) => row.fileId)
				.sort(),
			threads: (await ctx.db.query('supportThreads').take(100))
				.filter((row) => row.userId === ownerId)
				.map((row) => row.threadId)
				.sort()
		}));

	it.each([
		{ closed: false, migratedCount: 1 },
		{ closed: true, migratedCount: 0 }
	])(
		'links a visitor history only to an open account (closed: $closed)',
		async ({ closed, migratedCount }) => {
			const t = harness();
			const user = await createUser(t);
			const visitorId = await createVisitor(t);
			const threadId = await recordHistory(t, visitorId, 'file_1');
			if (closed) await closeAccount(t, user.id);

			expect(
				await t.mutation(internal.support.migration.linkVisitor, { visitorId, accountId: user.id })
			).toEqual({ migratedCount });

			const moved = { files: ['file_1'], threads: [threadId] };
			const none = { files: [], threads: [] };
			expect(await history(t, user.id)).toEqual(closed ? none : moved);
			expect(await history(t, visitorId)).toEqual(closed ? moved : none);
		}
	);

	it('moves a late visitor upload to an account closed after the link and keeps it through visitor cleanup', async () => {
		const t = harness();
		const user = await createUser(t);
		const visitorId = await createVisitor(t);
		await t.mutation(internal.support.migration.linkVisitor, { visitorId, accountId: user.id });
		const lateThread = await recordHistory(t, visitorId, 'file_late');
		await closeAccount(t, user.id);

		await vi.advanceTimersByTimeAsync(LATE_WRITE_WINDOW + 1_000);
		await t.finishInProgressScheduledFunctions();
		const late = { files: ['file_late'], threads: [lateThread] };
		expect(await history(t, user.id)).toEqual(late);

		vi.setSystemTime(Date.now() + 8 * DAY);
		await t.mutation(internal.visitors.cleanup.deleteStaleVisitors, {});
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(await rawRows(t, 'user', '_id', visitorId)).toEqual([]);
		expect(await history(t, user.id)).toEqual(late);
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

describe('authority after a close and a reopen', () => {
	async function closeAndReopen(t: Harness, user: { id: string }) {
		vi.stubEnv('CAPABILITY_PROFILE', 'local');
		vi.stubEnv('AUTUMN_SECRET_KEY', undefined);
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const admin = await createUser(t, { role: 'admin' });
		const adminSession = await createSession(t, admin.id);
		try {
			await createSession(t, user.id);
			await expect(
				t
					.withIdentity({ subject: admin.id, sessionId: adminSession.id })
					.action(api.account.closure.closeAccount, { userId: user.id })
			).resolves.toEqual({ success: true });
			await t.finishAllScheduledFunctions(vi.runAllTimers);
		} finally {
			vi.useRealTimers();
		}
		await closeAccount(t, user.id, Date.now() - REOPEN_COOLDOWN_MS);
		await expect(
			t
				.withIdentity({ subject: admin.id, sessionId: adminSession.id })
				.mutation(api.admin.mutations.reopenAccount, { userId: user.id })
		).resolves.toEqual({ success: true });
	}

	it('refuses the grant from before the closure and lets the user sign in and connect anew', async () => {
		const t = harness();
		const { user, client, tokens } = await offlineGrant(t);
		const cookie = await cookieSession(t, user.email);

		await closeAndReopen(t, user);

		expect(
			await (await t.fetch('/api/auth/get-session', { headers: { cookie } })).json()
		).toBeNull();
		expect((await t.fetch('/api/auth/convex/token', { headers: { cookie } })).status).toBe(401);
		const signedIn = await signIn(t, user.email);
		expect(signedIn.status).toBe(200);
		expect(((await signedIn.json()) as { user: { id: string } }).user.id).toBe(user.id);
		expect(await mcpToolsList(t, tokens.access_token)).toEqual(MCP_REFUSED);
		expect(await introspect(t, client, tokens.access_token)).toBe(false);
		expect(await introspect(t, client, tokens.refresh_token)).toBe(false);
		expect((await refresh(t, client, tokens.refresh_token)).status).toBe(400);
		const fresh = await exchange(
			t,
			client,
			await authorizationCode(t, client, await cookieSession(t, user.email))
		);
		expect(fresh.status).toBe(200);
		expect(await mcpToolsList(t, fresh.body.access_token)).toEqual(MCP_TOOLS);
	});

	it('refuses tokens from before the closure when their rows return beside a current consent', async () => {
		const t = harness();
		const { user, client, tokens } = await offlineGrant(t);
		const access = await rawRows(t, 'oauthAccessToken', 'userId', user.id);
		const refreshTokens = await rawRows(t, 'oauthRefreshToken', 'userId', user.id);

		await closeAndReopen(t, user);
		const fresh = await exchange(
			t,
			client,
			await authorizationCode(t, client, await cookieSession(t, user.email))
		);
		expect(fresh.status).toBe(200);
		const [current] = await rawRows(t, 'oauthConsent', 'userId', user.id);
		expect(current?.referenceId).toEqual(expect.any(String));
		expect(access[0]?.referenceId).toEqual(expect.any(String));
		expect(access.map((row) => row.referenceId)).not.toContain(current?.referenceId);
		expect(refreshTokens[0]?.referenceId).toEqual(expect.any(String));
		expect(refreshTokens.map((row) => row.referenceId)).not.toContain(current?.referenceId);
		for (const [model, rows] of [
			['oauthAccessToken', access],
			['oauthRefreshToken', refreshTokens]
		] as const) {
			for (const { _id, _creationTime, ...row } of rows) await rawInsert(t, model, row);
		}

		expect(await mcpToolsList(t, tokens.access_token)).toEqual(MCP_REFUSED);
		const refused = await refresh(t, client, tokens.refresh_token);
		expect(refused).toMatchObject({
			status: 400,
			body: { error: 'invalid_grant', error_description: 'grant revoked' }
		});
		expect(await mcpToolsList(t, fresh.body.access_token)).toEqual(MCP_TOOLS);
	});

	it('answers a reset link from before the closure with INVALID_TOKEN', async () => {
		const t = harness();
		const user = await createUser(t, { password: PASSWORD });
		const token = crypto.randomUUID();
		const now = Date.now();
		await rawInsert(t, 'verification', {
			identifier: `reset-password:${token}`,
			value: user.id,
			expiresAt: now + HOUR,
			createdAt: now,
			updatedAt: now
		});

		await closeAndReopen(t, user);

		const response = await t.fetch(
			'/api/auth/reset-password',
			post({ token, newPassword: 'Replaced-Correct-Horse-9' })
		);
		expect(await answer(response)).toEqual({ status: 400, code: 'INVALID_TOKEN' });
	});
});
