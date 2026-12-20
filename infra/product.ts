export const STACK_NAME = 'SaasStarter';

export type WebKind = 'cloudflare' | 'docker';
export type BackendKind = 'cloud' | 'selfHosted';

export interface Hosting {
	readonly web: WebKind;
	readonly backend: BackendKind;
}

export interface Product {
	readonly name: string;
	readonly compatibilityDate: string;
	readonly hosting: { readonly production: Hosting; readonly preview: Hosting };
	readonly stages: readonly string[];
}

export const PRODUCT = {
	name: 'saas-starter',
	compatibilityDate: '2026-03-31',
	hosting: {
		production: { web: 'cloudflare', backend: 'cloud' },
		preview: { web: 'cloudflare', backend: 'cloud' }
	},
	stages: []
} satisfies Product;
