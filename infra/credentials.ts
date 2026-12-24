export const DEPLOY_CREDENTIALS = [
	'CLOUDFLARE_API_TOKEN',
	'CLOUDFLARE_API_KEY',
	'CLOUDFLARE_EMAIL',
	'CLOUDFLARE_ACCOUNT_EMAIL',
	'CLOUDFLARE_ACCESS_CLIENT_ID',
	'CLOUDFLARE_ACCESS_CLIENT_SECRET',
	'CONVEX_ACCESS_TOKEN',
	'CF_API_TOKEN',
	'CF_PURGE_TOKEN',
	'CF_ACCESS_CLIENT_ID',
	'CF_ACCESS_CLIENT_SECRET',
	'CONVEX_MANAGEMENT_TOKEN',
	'CONVEX_DEPLOY_KEY',
	'CONVEX_PREVIEW_DEPLOY_KEY',
	'CONVEX_SELF_HOSTED_ADMIN_KEY',
	'CONVEX_INSTANCE_SECRET',
	'CONVEX_POSTGRES_URL',
	'DEPLOY_SSH_KEY',
	'DEPLOY_SSH_GATE',
	'GITHUB_TOKEN',
	'GH_TOKEN'
] as const;

const TRANSLATION_CREDENTIAL = 'TOLGEE_API_KEY';

const ENTRY_CREDENTIALS = [TRANSLATION_CREDENTIAL, 'GITHUB_TOKEN', 'GH_TOKEN'] as const;

const blank = <const Name extends string>(names: readonly Name[]) =>
	Object.fromEntries(names.map((name) => [name, ''])) as Record<Name, ''>;

export const stackEnv = () => blank(ENTRY_CREDENTIALS);

export const blankCredentials = () => blank([...DEPLOY_CREDENTIALS, TRANSLATION_CREDENTIAL]);

export const gateEnv = <Key>(runKey: Key) => ({ ...blankCredentials(), CONVEX_DEPLOY_KEY: runKey });

export const selfHostedGateEnv = <Url, Key>(url: Url, adminKey: Key) => ({
	...blankCredentials(),
	CONVEX_SELF_HOSTED_URL: url,
	CONVEX_SELF_HOSTED_ADMIN_KEY: adminKey
});
