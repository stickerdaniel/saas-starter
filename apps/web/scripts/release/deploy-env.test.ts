// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
	BUILD_OR_DEPLOY_ITEMS,
	buildMap,
	loadVarlockGraph,
	RUNTIME_ITEMS,
	runtimeBindings,
	type StageEnvInput
} from './deploy-env';

const stage = (build: StageEnvInput['build']): StageEnvInput => ({
	build,
	origin: 'https://app.example.test',
	sha: 'a'.repeat(40),
	convex: { url: 'https://stage.convex.cloud', siteUrl: 'https://stage.convex.site' }
});

const PRODUCTION_TELEMETRY = {
	PUBLIC_POSTHOG_API_KEY: 'phc_production_sentinel',
	PUBLIC_POSTHOG_HOST: 'https://posthog.production.example',
	PUBLIC_POSTHOG_ALLOWED_HOSTS: 'app.example.test',
	PUBLIC_SENTRY_DSN: 'https://production-sentinel@sentry.example/1',
	SENTRY_AUTH_TOKEN: 'sentry-token-sentinel',
	SENTRY_ORG: 'production-org',
	SENTRY_PROJECT: 'production-project'
};

const DEPLOY_CREDENTIALS = {
	CONVEX_DEPLOY_KEY: 'prod:team|deploy-key-sentinel',
	CONVEX_PREVIEW_DEPLOY_KEY: 'preview:team|preview-key-sentinel',
	CONVEX_MANAGEMENT_TOKEN: 'management-token-sentinel',
	TOLGEE_API_KEY: 'tolgee-key-sentinel',
	CF_PURGE_TOKEN: 'purge-token-sentinel',
	SENTRY_AUTH_TOKEN: 'sentry-token-sentinel',
	CF_ACCESS_CLIENT_SECRET: 'access-secret-sentinel',
	PREVIEW_BYPASS_SECRET: 'bypass-secret-sentinel',
	AUTUMN_PROD_SECRET_KEY: 'autumn-secret-sentinel'
};

const decodedGraph = (secrets: Record<string, string>) =>
	JSON.parse(secrets.__VARLOCK_ENV ?? 'null') as { config: Record<string, { value?: unknown }> };

describe('build map', () => {
	it('blanks every telemetry value of a preview the parent environment holds', () => {
		const seen: Record<string, string | undefined> = {
			...process.env,
			...PRODUCTION_TELEMETRY,
			...buildMap(stage('preview'))
		};
		for (const name of Object.keys(PRODUCTION_TELEMETRY)) expect(seen[name]).toBe('');
		expect(seen).toMatchObject({
			CLOUDFLARE_BUILD: 'preview',
			PUBLIC_SITE_URL: 'https://app.example.test',
			PUBLIC_CONVEX_URL: 'https://stage.convex.cloud',
			APP_BUILD_SHA: 'a'.repeat(40),
			__VARLOCK_ENV: ''
		});
	});

	it('blanks every runtime-only value the parent environment holds', () => {
		const seen: Record<string, string | undefined> = {
			...process.env,
			CONVEX_INTERNAL_URL: 'http://convex.internal:3210',
			AUTH_E2E_TEST_SECRET: 'e2e-secret-sentinel',
			...buildMap(stage('production'))
		};
		expect(seen).toMatchObject({ CONVEX_INTERNAL_URL: '', AUTH_E2E_TEST_SECRET: '' });
	});

	it('keeps the telemetry of a production build', () => {
		const seen = { ...process.env, ...PRODUCTION_TELEMETRY, ...buildMap(stage('production')) };
		expect(seen).toMatchObject(PRODUCTION_TELEMETRY);
	});
});

describe('runtime projection', () => {
	it('keeps every deploy credential out of the bindings and the decoded graph', () => {
		const bindings = runtimeBindings(stage('production'), {
			...process.env,
			...DEPLOY_CREDENTIALS,
			CONVEX_INTERNAL_URL: 'http://convex.internal:3210'
		});
		const published = JSON.stringify({
			...bindings,
			graph: decodedGraph(bindings.secrets)
		});
		for (const sentinel of Object.values(DEPLOY_CREDENTIALS))
			expect(published).not.toContain(sentinel);
		expect(bindings.secrets.CONVEX_INTERNAL_URL).toBe('http://convex.internal:3210');
		expect(bindings.vars).toMatchObject({
			PUBLIC_SITE_URL: 'https://app.example.test',
			PUBLIC_CONVEX_URL: 'https://stage.convex.cloud',
			VARLOCK_ENV: 'production'
		});
		expect(Object.keys(decodedGraph(bindings.secrets).config).sort()).toEqual(
			[...RUNTIME_ITEMS].sort()
		);
	});

	it('binds no production telemetry on a preview', () => {
		const bindings = runtimeBindings(stage('preview'), {
			...process.env,
			...PRODUCTION_TELEMETRY
		});
		const published = JSON.stringify({ ...bindings, graph: decodedGraph(bindings.secrets) });
		expect(published).not.toContain('phc_production_sentinel');
		expect(published).not.toContain('production-sentinel@sentry.example');
	});

	it('places every schema item in exactly one list', () => {
		const items = Object.keys(loadVarlockGraph(process.env).config).sort();
		const listed = [...RUNTIME_ITEMS, ...BUILD_OR_DEPLOY_ITEMS];
		expect(new Set(listed).size).toBe(listed.length);
		expect([...listed].sort()).toEqual(items);
	});
});
