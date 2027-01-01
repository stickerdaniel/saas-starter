import type { BetterAuthOptions } from 'better-auth';

const field = { type: 'string', required: true } as const;
const unique = { ...field, unique: true } as const;

export const tableRules = () =>
	({
		plugins: [
			{
				id: 'table-rules',
				schema: {
					oauthClient: { fields: { clientId: unique } },
					oauthResource: { fields: { identifier: unique } },
					oauthClientResource: {
						fields: { clientId: field, resourceId: field },
						indexes: [{ fields: ['clientId', 'resourceId'], unique: true }]
					},
					oauthRefreshToken: { fields: { token: unique } },
					oauthAccessToken: { fields: { token: unique } },
					organization: { fields: { slug: unique } }
				}
			}
		]
	}) satisfies BetterAuthOptions;
