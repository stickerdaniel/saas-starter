export const DEPLOY_CREDENTIALS = [
	'CLOUDFLARE_API_TOKEN',
	'CLOUDFLARE_API_KEY',
	'CLOUDFLARE_EMAIL',
	'CLOUDFLARE_ACCOUNT_EMAIL',
	'CLOUDFLARE_ACCESS_CLIENT_ID',
	'CLOUDFLARE_ACCESS_CLIENT_SECRET',
	'CONVEX_ACCESS_TOKEN',
	'CF_API_TOKEN',
	'CONVEX_MANAGEMENT_TOKEN',
	'CONVEX_DEPLOY_KEY',
	'CONVEX_PREVIEW_DEPLOY_KEY'
] as const;

export type BlankedCredentials = Record<(typeof DEPLOY_CREDENTIALS)[number], ''>;

export const blankCredentials = (): BlankedCredentials =>
	Object.fromEntries(DEPLOY_CREDENTIALS.map((name) => [name, ''])) as BlankedCredentials;

export const gateEnv = <Key>(runKey: Key) => ({ ...blankCredentials(), CONVEX_DEPLOY_KEY: runKey });
