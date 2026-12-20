export const STACK_NAME = 'SaasStarter';

export type WebKind = 'cloudflare' | 'docker';
export type BackendKind = 'cloud' | 'selfHosted';

export interface Hosting {
	readonly web: WebKind;
	readonly backend: BackendKind;
}

export interface WebRelease {
	readonly stage: string;
	readonly origin: string;
	readonly convex: { readonly url: string; readonly siteUrl: string };
}

export interface DockerWeb {
	readonly proxy: 'caddy' | 'external';
	readonly healthcheck: `/${string}`;
	readonly environment: (release: WebRelease) => Record<string, string>;
}

export interface Product {
	readonly name: string;
	readonly compatibilityDate: string;
	readonly hosting: { readonly production: Hosting; readonly preview: Hosting };
	readonly stages: readonly string[];
	readonly web: DockerWeb;
}

export const PRODUCT = {
	name: 'saas-starter',
	compatibilityDate: '2026-03-31',
	hosting: {
		production: { web: 'cloudflare', backend: 'cloud' },
		preview: { web: 'cloudflare', backend: 'cloud' }
	},
	stages: [],
	web: {
		proxy: 'caddy',
		healthcheck: '/_app/version.json',
		environment: () => ({})
	}
} satisfies Product;
