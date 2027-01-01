// @vitest-environment node
import { createHash } from 'node:crypto';
import { getOAuthProviderApi } from '@better-auth/oauth-provider';
import { betterAuth } from 'better-auth';
import { createAuthEndpoint, isAPIError } from 'better-auth/api';
import * as Schema from 'effect/Schema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { components, internal } from '../../convex/_generated/api';
import {
	HOUR,
	RESOURCE,
	closeAccount,
	createUser,
	harness,
	rawInsert,
	stubAuthEnv,
	type Harness
} from '../account/lifecycle.fixtures';
import { createAuthOptions } from '../authServer';
import { createOAuthProvider } from './provider';

const NOW = Date.UTC(2026, 11, 24, 12);
const TOKEN = 'issued-access-token';
const CLIENT = 'connected-app';
const GRANT = '3';
const OTHER_RESOURCE = 'https://other.test/mcp';

beforeEach(() => {
	stubAuthEnv();
	vi.useFakeTimers({ now: NOW - HOUR, toFake: ['Date'] });
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

type Fields = Record<string, unknown>;
type Rows = {
	token?: Fields;
	client?: Fields | null;
	consent?: Fields | null;
	resource?: Fields | null;
};
type Setup = { t: Harness; userId: string };
type Change = (setup: Setup) => Promise<Rows>;

const setField = (t: Harness, userId: string, update: { banned: boolean }) =>
	t.mutation(components.betterAuth.adapter.updateOne, {
		input: { model: 'user', where: [{ field: '_id', operator: 'eq', value: userId }], update }
	});

const removeUser = (t: Harness, userId: string) =>
	t.mutation(components.betterAuth.adapter.deleteOne, {
		input: { model: 'user', where: [{ field: '_id', operator: 'eq', value: userId }] }
	});

const withSession =
	(fields: Fields = {}): Change =>
	async ({ t, userId }) => ({
		token: {
			sessionId: await rawInsert(t, 'session', {
				userId,
				token: crypto.randomUUID(),
				expiresAt: NOW + HOUR,
				createdAt: NOW - HOUR,
				updatedAt: NOW - HOUR,
				...fields
			})
		}
	});

const endedSession: Change = async (setup) => {
	const rows = await withSession()(setup);
	await setup.t.mutation(components.betterAuth.adapter.deleteMany, {
		input: { model: 'session', where: [{ field: 'userId', operator: 'eq', value: setup.userId }] },
		paginationOpts: { cursor: null, numItems: 10 }
	});
	return rows;
};

const impersonation =
	(admin: 'open' | 'closed'): Change =>
	async (setup) => {
		const { id } = await createUser(setup.t, { role: 'admin' });
		const rows = await withSession({ impersonatedBy: id })(setup);
		if (admin === 'closed') await closeAccount(setup.t, id);
		return rows;
	};

const rows =
	(changed: Rows): Change =>
	async () =>
		changed;

const grantedToken = async (change: Change) => {
	const t = harness();
	const { id: userId } = await createUser(t);
	const changed = await change({ t, userId });
	const insert = async (
		model: 'oauthClient' | 'oauthConsent' | 'oauthResource' | 'oauthAccessToken',
		data: Fields,
		fields: Fields | null | undefined
	) => {
		if (fields !== null) await rawInsert(t, model, { ...data, ...fields });
	};
	const at = { createdAt: NOW - HOUR, updatedAt: NOW - HOUR };
	await insert(
		'oauthClient',
		{ clientId: CLIENT, redirectUris: ['http://127.0.0.1:43111/callback'], ...at },
		changed.client
	);
	await insert(
		'oauthConsent',
		{ clientId: CLIENT, userId, referenceId: GRANT, scopes: ['mcp:read', 'mcp:write'], ...at },
		changed.consent
	);
	await insert('oauthResource', { identifier: RESOURCE, name: RESOURCE, ...at }, changed.resource);
	await insert('oauthResource', { identifier: OTHER_RESOURCE, name: 'Other', ...at }, {});
	await insert(
		'oauthAccessToken',
		{
			token: createHash('sha256').update(TOKEN).digest('base64url'),
			clientId: CLIENT,
			userId,
			referenceId: GRANT,
			resources: [RESOURCE],
			scopes: ['mcp:read', 'mcp:write'],
			expiresAt: NOW + HOUR,
			createdAt: NOW - HOUR
		},
		changed.token
	);
	vi.setSystemTime(NOW);
	return { t, userId };
};

const verify = (t: Harness, token = TOKEN) =>
	t.query(internal.oauth.access.verify, { token, audiences: [RESOURCE] });

/** Whether `@better-auth/oauth-provider` itself reports the token active. */
const libraryAccepts = (t: Harness, token = TOKEN) =>
	t.run(async (ctx) => {
		const provider = createOAuthProvider(ctx);
		const oracle = {
			id: 'oracle',
			endpoints: {
				oracle: createAuthEndpoint(
					'/oracle',
					{
						method: 'POST',
						body: Schema.toStandardSchemaV1(Schema.Struct({ token: Schema.String })),
						metadata: { SERVER_ONLY: true }
					},
					async (endpointCtx) => {
						try {
							await getOAuthProviderApi(endpointCtx, provider.options).requireActiveAccessToken(
								endpointCtx.body.token
							);
							return true;
						} catch (error) {
							if (isAPIError(error)) return false;
							throw error;
						}
					}
				)
			}
		};
		const options = createAuthOptions(ctx);
		const auth = betterAuth({ ...options, plugins: [...options.plugins, oracle] });
		return await auth.api.oracle({ body: { token } });
	});

const accepted = (userId: string) => ({
	userId,
	clientId: CLIENT,
	scopes: ['mcp:read', 'mcp:write'],
	expiresAt: NOW + HOUR,
	grant: GRANT,
	audience: RESOURCE,
	useRecordedAt: null
});

describe('access to /mcp', () => {
	it.each<[string, Change, Fields?]>([
		['a granted token', rows({})],
		['a token of a live session', withSession()],
		['a token whose session expires now', withSession({ expiresAt: NOW })],
		['a token of a session an open admin impersonates with', impersonation('open')],
		['a token that expires now', rows({ token: { expiresAt: NOW } }), { expiresAt: NOW }],
		['a token for a disabled resource', rows({ resource: { disabled: true } })],
		['a token for two resources', rows({ token: { resources: [OTHER_RESOURCE, RESOURCE] } })],
		[
			'a token beyond the scopes of its consent',
			rows({ consent: { scopes: ['mcp:read'] } }),
			{ scopes: ['mcp:read'] }
		]
	])('admits %s, as the library does', async (_name, change, differs = {}) => {
		const { t, userId } = await grantedToken(change);
		expect(await verify(t)).toEqual({ ...accepted(userId), ...differs });
		expect(await libraryAccepts(t)).toBe(true);
	});

	it.each<[string, Change]>([
		['an expired token', rows({ token: { expiresAt: NOW - 1 } })],
		['a token with an empty expiry', rows({ token: { expiresAt: null } })],
		['a token without an expiry', rows({ token: { expiresAt: undefined } })],
		['a revoked token', rows({ token: { revoked: NOW - 1 } })],
		['a token of an unknown client', rows({ client: null })],
		['a token of a disabled client', rows({ client: { disabled: true } })],
		['a token of a discovered client', rows({ client: { clientDiscoveryId: 'directory' } })],
		['a token of an expired session', withSession({ expiresAt: NOW - 1 })],
		['a token of an ended session', endedSession],
		['a token of a session a closed admin impersonates with', impersonation('closed')],
		[
			'a token for a resource without a row',
			rows({ token: { resources: [RESOURCE, 'https://gone.test/mcp'] } })
		],
		[
			'a token for more than 64 resources',
			rows({ token: { resources: Array(65).fill(RESOURCE) } })
		],
		[
			'a token of a deleted user',
			async ({ t, userId }) => {
				await removeUser(t, userId);
				return {};
			}
		],
		[
			'a token of a closed account',
			async ({ t, userId }) => {
				await closeAccount(t, userId);
				return {};
			}
		]
	])('refuses %s, as the library does', async (_name, change) => {
		const { t } = await grantedToken(change);
		expect(await verify(t)).toBeNull();
		expect(await libraryAccepts(t)).toBe(false);
	});

	it.each<[string, Change]>([
		[
			'a token of a banned user',
			async ({ t, userId }) => {
				await setField(t, userId, { banned: true });
				return {};
			}
		],
		['a token bound to a key', rows({ token: { confirmation: '{"jkt":"thumbprint"}' } })],
		['a token without a user', rows({ token: { userId: null } })],
		['a token without a grant', rows({ token: { referenceId: null } })],
		['a token without a resource', rows({ token: { resources: null } })],
		['a token for another resource', rows({ token: { resources: [OTHER_RESOURCE] } })],
		['a token without a consent', rows({ consent: null })],
		['a token of an earlier grant', rows({ consent: { referenceId: '4' } })]
	])('refuses %s, which the library reports active', async (_name, change) => {
		const { t } = await grantedToken(change);
		expect(await verify(t)).toBeNull();
		expect(await libraryAccepts(t)).toBe(true);
	});

	it('refuses an unknown token and the stored hash of a token', async () => {
		const { t } = await grantedToken(rows({}));
		const stored = createHash('sha256').update(TOKEN).digest('base64url');
		for (const token of ['unknown', stored, '']) {
			expect(await verify(t, token)).toBeNull();
			expect(await libraryAccepts(t, token)).toBe(false);
		}
	});

	it('refuses every token while a resource of the app has no row', async () => {
		const { t } = await grantedToken(
			rows({ resource: null, token: { resources: [OTHER_RESOURCE] } })
		);
		const ask = () =>
			t.query(internal.oauth.access.verify, { token: TOKEN, audiences: [OTHER_RESOURCE] });
		expect(await ask()).toBeNull();
		await rawInsert(t, 'oauthResource', { identifier: RESOURCE, name: RESOURCE });
		expect(await ask()).toMatchObject({ audience: OTHER_RESOURCE });
	});
});
