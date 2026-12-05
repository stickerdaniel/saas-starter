import type { GenericCtx } from '@convex-dev/better-auth';
import { getOAuthProviderApi, oauthProvider } from '@better-auth/oauth-provider';
import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthEndpoint, isAPIError } from 'better-auth/api';
import * as Schema from 'effect/Schema';
import { components, internal } from '../../convex/_generated/api';
import type { DataModel } from '../../convex/_generated/dataModel';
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

export const oauthProviderOptions = (ctx: GenericCtx<DataModel>) => ({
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

export const createOAuthProvider = (ctx: GenericCtx<DataModel>) =>
	oauthProvider(oauthProviderOptions(ctx));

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
