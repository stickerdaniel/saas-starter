import type { DataModelFromSchemaDefinition } from 'convex/server';
import * as Base64Url from 'effect/encoding/Base64Url';
import { components } from '../../convex/_generated/api';
import type { QueryCtx } from '../../convex/_generated/server';
import type authSchema from '../../convex-components/betterAuth/schema';
import { isOpenUser } from '../account/lifecycle';
import { mcpAudiences } from './resource';

type AuthRows = DataModelFromSchemaDefinition<typeof authSchema>;
type Reader = Pick<QueryCtx, 'runQuery'>;
type FindOneArgs = (typeof components.betterAuth.adapter.findOne)['_args'];

const findBy = async <Model extends FindOneArgs['model']>(
	ctx: Reader,
	model: Model,
	field: string,
	value: string
) =>
	(await ctx.runQuery(components.betterAuth.adapter.findOne, {
		model,
		where: [{ field, operator: 'eq', value }]
	} as FindOneArgs)) as AuthRows[Model]['document'] | null;

/** The form `@better-auth/oauth-provider` stores an opaque token in. */
const storedToken = async (token: string) =>
	Base64Url.encode(
		new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))
	);

const CLIENT_ID = /^[\x20-\x7E]+$/u;

const isUsableClient = async (ctx: Reader, clientId: string) => {
	if (!CLIENT_ID.test(clientId)) return false;
	const client = await findBy(ctx, 'oauthClient', 'clientId', clientId);
	return client !== null && !client.disabled && !client.clientDiscoveryId;
};

const isLiveSession = async (ctx: Reader, sessionId: string, now: number) => {
	const session = await findBy(ctx, 'session', '_id', sessionId);
	if (session === null || session.expiresAt < now) return false;
	if (!(await isOpenUser(ctx, session.userId))) return false;
	return typeof session.impersonatedBy !== 'string' || isOpenUser(ctx, session.impersonatedBy);
};

const MAX_AUDIENCES = 64;

/** A resource stays valid while its row exists, `disabled` only stops new tokens. */
const areKnownResources = async (ctx: Reader, resources: readonly string[]) => {
	if (resources.length === 0 || resources.length > MAX_AUDIENCES) return false;
	const identifiers = [...new Set([...resources, ...mcpAudiences()])];
	const rows = await Promise.all(
		identifiers.map((identifier) => findBy(ctx, 'oauthResource', 'identifier', identifier))
	);
	return rows.every((row) => row !== null);
};

/**
 * The grant behind an opaque access token, read without Better Auth. Refuses a token that is
 * unknown, expired, revoked, bound to a key, without a user, grant or known resource, of an
 * unusable client, or of a session that ended. The caller checks the user and the consent.
 */
export const readActiveToken = async (ctx: Reader, token: string) => {
	const now = Date.now();
	const row = await findBy(ctx, 'oauthAccessToken', 'token', await storedToken(token));
	if (row === null || !row.expiresAt || row.expiresAt < now) return null;
	if (row.revoked != null || row.confirmation != null) return null;
	const { userId, clientId, referenceId, sessionId, scopes, expiresAt } = row;
	const resources = row.resources ?? [];
	if (!userId || typeof referenceId !== 'string') return null;
	if (!(await isUsableClient(ctx, clientId))) return null;
	if (sessionId && !(await isLiveSession(ctx, sessionId, now))) return null;
	if (!(await areKnownResources(ctx, resources))) return null;
	return { userId, clientId, grant: referenceId, resources, scopes, expiresAt };
};
