export const STACK_NAME = 'SaasStarter';

export type WebKind = 'cloudflare' | 'docker';
export type BackendKind = 'cloud' | 'selfHosted';
export type BackendForm = 'managed' | 'external';
export type Proxy = 'caddy' | 'external';
export type StageProxy = Proxy | 'shared';

export interface Hosting {
	readonly web: WebKind;
	readonly backend: BackendKind;
}

export interface WebRelease {
	readonly stage: string;
	readonly origin: string;
	readonly convex: { readonly url: string; readonly siteUrl: string };
}

export interface Log {
	readonly driver: string;
	readonly options: Readonly<Record<string, string>>;
}

export interface DockerWeb {
	readonly proxy: Proxy;
	readonly healthcheck: `/${string}`;
	readonly environment: (release: WebRelease) => Record<string, string>;
	readonly memory: string;
	readonly swap: string;
	readonly init: boolean;
	readonly log: Log;
}

export interface SelfHostedBackend {
	readonly form: BackendForm;
	readonly image: `${string}@sha256:${string}`;
	readonly memory: string;
	readonly environment: Readonly<Record<string, string>>;
	readonly previewEnvironment: Readonly<Record<string, string>>;
	readonly postgres: { readonly requireSsl: boolean } | undefined;
	readonly log: Log;
	readonly convexEnv: readonly string[];
}

export interface Product {
	readonly name: string;
	readonly compatibilityDate: string;
	readonly hosting: { readonly production: Hosting; readonly preview: Hosting };
	readonly preview: { readonly maxStages: number; readonly expireAfterDays: number };
	readonly stages: readonly string[];
	readonly web: DockerWeb;
	readonly backend: SelfHostedBackend;
}

const LOG: Log = { driver: 'local', options: { 'max-size': '20m', 'max-file': '5' } };

export const PRODUCT = {
	name: 'saas-starter',
	compatibilityDate: '2026-03-31',
	hosting: {
		production: { web: 'cloudflare', backend: 'cloud' },
		preview: { web: 'cloudflare', backend: 'cloud' }
	},
	preview: { maxStages: 3, expireAfterDays: 2 },
	stages: ['staging'],
	web: {
		proxy: 'caddy',
		healthcheck: '/.well-known/e2e-config.json',
		environment: () => ({}),
		memory: '1g',
		swap: '0',
		init: true,
		log: LOG
	},
	backend: {
		form: 'managed',
		image:
			'ghcr.io/convex/convex-backend@sha256:3f80ac31cae019a7bf7cd638bf4c2b046e3f0f1038fe673c1e7679c1a43577f7',
		memory: '4g',
		environment: {
			DISABLE_BEACON: 'true',
			ISOLATE_MAX_USER_HEAP_SIZE: '134217728',
			ISOLATE_MAX_HEAP_EXTRA_SIZE: '134217728'
		},
		previewEnvironment: { DATABASE_UDF_USER_TIMEOUT_SECONDS: '5' },
		postgres: undefined,
		log: LOG,
		convexEnv: [
			'BETTER_AUTH_SECRET',
			'PREVIEW_ADMIN_PASSWORD',
			'AUTH_E2E_TEST_SECRET',
			'AUTUMN_SECRET_KEY',
			'OPENROUTER_API_KEY',
			'RESEND_API_KEY',
			'AUTH_EMAIL',
			'EMAIL_ASSET_URL'
		]
	}
} satisfies Product;
