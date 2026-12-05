// @vitest-environment node
import { createHash, randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { components } from '../../convex/_generated/api';
import {
	PASSWORD,
	RESOURCE,
	SITE_URL,
	createSession,
	createUser,
	harness,
	rawRows,
	stubAuthEnv,
	type Harness
} from '../account/lifecycle.fixtures';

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

const post = (body: unknown, headers: Record<string, string>) => ({
	method: 'POST',
	headers: { 'content-type': 'application/json', origin: SITE_URL, ...headers },
	body: JSON.stringify(body)
});

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

type Client = { clientId: string; clientSecret: string };

async function register(t: Harness): Promise<Client> {
	const response = await t.fetch(
		'/api/auth/oauth2/register',
		post(
			{
				client_name: 'Impersonation client',
				redirect_uris: [REDIRECT_URI],
				token_endpoint_auth_method: 'client_secret_post',
				grant_types: ['authorization_code', 'refresh_token'],
				response_types: ['code']
			},
			{}
		)
	);
	expect(response.status).toBe(201);
	const body = (await response.json()) as { client_id: string; client_secret: string };
	return { clientId: body.client_id, clientSecret: body.client_secret };
}

async function setup() {
	const t = harness();
	const user = await createUser(t, { password: PASSWORD });
	const admin = await createUser(t, { role: 'admin' });
	const own = await createSession(t, user.id);
	const impersonation = await createSession(t, user.id, { impersonatedBy: admin.id });
	const client = await register(t);
	return { t, user, admin, own, impersonation, client };
}

const verifier = randomBytes(48).toString('base64url');

const authorizeQuery = (client: Client) =>
	new URLSearchParams({
		response_type: 'code',
		client_id: client.clientId,
		redirect_uri: REDIRECT_URI,
		state: 'state',
		scope: 'mcp:read mcp:write offline_access',
		resource: RESOURCE,
		code_challenge: createHash('sha256').update(verifier).digest('base64url'),
		code_challenge_method: 'S256'
	});

const authorize = (t: Harness, client: Client, token: string) =>
	t.fetch(`/api/auth/oauth2/authorize?${authorizeQuery(client)}`, {
		headers: bearer(token)
	});

const target = async (response: Response) =>
	new URL(
		response.headers.get('location') ?? ((await response.json()) as { url: string }).url,
		SITE_URL
	);

const consent = (t: Harness, oauthQuery: string, token: string) =>
	t.fetch(
		'/api/auth/oauth2/consent',
		post({ accept: true, oauth_query: oauthQuery }, bearer(token))
	);

/** Runs authorize and consent with the given session and returns the signed query and the code. */
async function grant(t: Harness, client: Client, token: string) {
	const oauthQuery = (await target(await authorize(t, client, token))).search.slice(1);
	const accepted = await consent(t, oauthQuery, token);
	expect(accepted.status).toBe(200);
	const code = (await target(accepted)).searchParams.get('code') ?? '';
	return { oauthQuery, code };
}

const exchange = async (t: Harness, client: Client, code: string) => {
	const response = await t.fetch('/api/auth/oauth2/token', {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({
			grant_type: 'authorization_code',
			code,
			redirect_uri: REDIRECT_URI,
			client_id: client.clientId,
			client_secret: client.clientSecret,
			code_verifier: verifier,
			resource: RESOURCE
		}).toString()
	});
	return { status: response.status, body: (await response.json()) as { error?: string } };
};

const refusal = async (response: Response) => ({
	status: response.status,
	code: ((await response.json()) as { code?: string }).code
});

const IMPERSONATION_REFUSED = { status: 403, code: 'IMPERSONATION_GRANT_REFUSED' };

const grantRows = async (t: Harness, userId: string) => [
	...(await rawRows(t, 'oauthAccessToken', 'userId', userId)),
	...(await rawRows(t, 'oauthRefreshToken', 'userId', userId))
];

describe('OAuth grants from an impersonation session', () => {
	it('refuses authorize for a client the user already consented to', async () => {
		const { t, own, impersonation, client } = await setup();
		await grant(t, client, own.token);

		const response = await authorize(t, client, impersonation.token);

		expect(await refusal(response)).toEqual(IMPERSONATION_REFUSED);
	});

	it('refuses consent and stores none', async () => {
		const { t, user, own, impersonation, client } = await setup();
		const oauthQuery = (await target(await authorize(t, client, own.token))).search.slice(1);

		const response = await consent(t, oauthQuery, impersonation.token);

		expect(await refusal(response)).toEqual(IMPERSONATION_REFUSED);
		expect(await rawRows(t, 'oauthConsent', 'userId', user.id)).toEqual([]);
	});

	it('refuses the exchange of a code issued to an impersonation session', async () => {
		const { t, user, admin, own, client } = await setup();
		const { code } = await grant(t, client, own.token);
		await t.mutation(components.betterAuth.adapter.updateOne, {
			input: {
				model: 'session',
				where: [{ field: 'token', operator: 'eq', value: own.token }],
				update: { impersonatedBy: admin.id }
			}
		});

		const exchanged = await exchange(t, client, code);

		expect(exchanged).toEqual({
			status: 400,
			body: expect.objectContaining({ error: 'invalid_grant' })
		});
		expect(await grantRows(t, user.id)).toEqual([]);
	});

	it('keeps the user’s own session authorizing and exchanging', async () => {
		const { t, user, own, client } = await setup();
		const { code } = await grant(t, client, own.token);

		expect((await exchange(t, client, code)).status).toBe(200);
		expect(await grantRows(t, user.id)).not.toEqual([]);
	});
});
