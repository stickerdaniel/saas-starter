import type { GenericCtx } from '@convex-dev/better-auth';
import {
	getOAuthProviderApi,
	getOAuthProviderState,
	oauthProvider
} from '@better-auth/oauth-provider';
import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthEndpoint, createAuthMiddleware, isAPIError } from 'better-auth/api';
import * as Schema from 'effect/Schema';
import { components, internal } from '../../convex/_generated/api';
import type { DataModel } from '../../convex/_generated/dataModel';
import { consentDestination, hasOneDestination } from '../../shared/mcp/consent-destination';
import { currentEpoch } from './grants';
import { CONSENT_PAGE_PATH, mcpAudiences, mcpResourceUrl, OAUTH_SCOPES } from './resource';

const readEpoch = (ctx: GenericCtx<DataModel>, userId: string): Promise<number> =>
	'db' in ctx
		? currentEpoch(ctx.db, userId)
		: ctx.runQuery(internal.oauth.connections.epoch, { userId });

const IMPERSONATION_GRANT_REFUSED = {
	code: 'IMPERSONATION_GRANT_REFUSED',
	message: 'An impersonation session cannot authorize an OAuth client'
};

const assertCodeSessionIsOwn = async (ctx: GenericCtx<DataModel>, sessionId: string) => {
	const session = await ctx.runQuery(components.betterAuth.adapter.findOne, {
		model: 'session',
		where: [{ field: '_id', operator: 'eq', value: sessionId }],
		select: ['impersonatedBy']
	});
	if (session === null || session.impersonatedBy) {
		throw new APIError('BAD_REQUEST', {
			error: 'invalid_grant',
			error_description: 'the session of this code cannot grant access'
		});
	}
};

const CONSENT_ENDPOINT_PATH = '/oauth2/consent';

const NO_GRANT = 'unconfirmed';

type ConsentAnswer = { allowed: boolean };

const isDestinationConfirmed = async (ctx: GenericCtx<DataModel>, answer: ConsentAnswer) => {
	const request = new URLSearchParams((await getOAuthProviderState())?.query);
	if (consentDestination(request).kind === 'unknown') return false;
	if (answer.allowed) return true;
	const client = await ctx.runQuery(components.betterAuth.adapter.findOne, {
		model: 'oauthClient',
		where: [{ field: 'clientId', operator: 'eq', value: request.get('client_id') }],
		select: ['redirectUris']
	});
	return hasOneDestination(client?.redirectUris ?? []);
};

const oauthProviderOptions = (ctx: GenericCtx<DataModel>, answer: ConsentAnswer) => ({
	loginPage: '/signin',
	consentPage: CONSENT_PAGE_PATH,
	disableJwtPlugin: true,
	scopes: [...OAUTH_SCOPES],
	allowDynamicClientRegistration: true,
	allowUnauthenticatedClientRegistration: true,
	clientRegistrationDefaultApplicationType: 'infer' as const,
	allowPublicClientPrelogin: true,
	resources: mcpAudiences(),
	clientRegistrationDefaultResources: [mcpResourceUrl()],
	postLogin: {
		page: CONSENT_PAGE_PATH,
		shouldRedirect: () => false,
		consentReferenceId: async ({
			user,
			session
		}: {
			user: { id: string };
			session: Record<string, unknown>;
		}) => {
			if (session.impersonatedBy) throw new APIError('FORBIDDEN', IMPERSONATION_GRANT_REFUSED);
			if (!(await isDestinationConfirmed(ctx, answer))) return NO_GRANT;
			return String(await readEpoch(ctx, user.id));
		}
	},
	customAccessTokenClaims: ({ referenceId }: { referenceId?: string }) =>
		referenceId === undefined ? {} : { grant: referenceId },
	customTokenResponseFields: async ({
		verificationValue
	}: {
		verificationValue?: { sessionId: string };
	}) => {
		if (verificationValue) await assertCodeSessionIsOwn(ctx, verificationValue.sessionId);
		return {};
	}
});

export const createOAuthProvider = (ctx: GenericCtx<DataModel>) => {
	const answer: ConsentAnswer = { allowed: false };
	const provider = oauthProvider(oauthProviderOptions(ctx, answer));
	return {
		...provider,
		hooks: {
			...provider.hooks,
			before: [
				...provider.hooks.before,
				{
					matcher: ({ path }: { path?: string }) => path === CONSENT_ENDPOINT_PATH,
					handler: createAuthMiddleware(async ({ body }) => {
						answer.allowed = body?.accept === true;
					})
				}
			]
		}
	};
};

export const mcpAccess = (provider: ReturnType<typeof createOAuthProvider>) =>
	({
		id: 'mcp-access',
		endpoints: {
			mcpAccessVerify: createAuthEndpoint(
				'/mcp-access/verify',
				{
					method: 'POST',
					body: Schema.toStandardSchemaV1(Schema.Struct({ token: Schema.String })),
					metadata: { SERVER_ONLY: true }
				},
				async (endpointCtx) => {
					try {
						return await getOAuthProviderApi(
							endpointCtx,
							provider.options
						).requireActiveAccessToken(endpointCtx.body.token);
					} catch (error) {
						if (isAPIError(error)) return null;
						throw error;
					}
				}
			)
		}
	}) satisfies BetterAuthPlugin;
