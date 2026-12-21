import { afterEach, describe, expect, it } from 'bun:test';
import { appOrigin } from './app.ts';
import { PRODUCT, type Product } from './product.ts';
import { resolveStage } from './stage.ts';

const ZONE = { WORKERS_SUBDOMAIN: 'zone', CONVEX_PROJECT_ID: '7' };
const SELF_HOSTED = {
	DEPLOY_DOCKER_ENDPOINT: 'ssh://deploy@host.example.test',
	DEPLOY_ORIGIN: 'https://rehearsal.example.test/',
	SITE_URL: 'https://app.example.test/',
	CONVEX_SELF_HOSTED_URL: 'https://api.example.test/',
	CONVEX_SELF_HOSTED_SITE_URL: 'https://actions.example.test',
	CONVEX_SELF_HOSTED_ADMIN_KEY: 'admin-key',
	CONVEX_INSTANCE_SECRET: 'c'.repeat(64)
};
const SELF_HOSTED_PRODUCT: Product = {
	...PRODUCT,
	hosting: {
		production: { web: 'docker', backend: 'selfHosted' },
		preview: PRODUCT.hosting.preview
	},
	stages: ['eu'],
	backend: { ...PRODUCT.backend, form: 'external' }
};
const MANAGED_PRODUCT: Product = {
	...SELF_HOSTED_PRODUCT,
	backend: { ...PRODUCT.backend, form: 'managed' }
};
const saved = { PUBLIC_SITE_URL: process.env.PUBLIC_SITE_URL, SITE_URL: process.env.SITE_URL };

afterEach(() => {
	for (const [name, value] of Object.entries(saved)) {
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
	}
});

describe('stage decisions', () => {
	it('deploys prod as the product Worker on the production deployment and keeps it', () => {
		process.env.PUBLIC_SITE_URL = 'https://app.example.test/';
		delete process.env.SITE_URL;
		expect(resolveStage('prod', ZONE, appOrigin)).toEqual({
			name: 'prod',
			kind: 'production',
			build: 'production',
			pullRequest: null,
			web: {
				kind: 'cloudflare',
				workerName: PRODUCT.name,
				platformUrl: `https://${PRODUCT.name}.zone.workers.dev`
			},
			backend: { kind: 'cloud', projectId: 7, deployment: { type: 'prod' } },
			origin: 'https://app.example.test',
			retain: true,
			outputTail: 0
		});
	});

	it('deploys a pull request on its own Worker and preview deployment', () => {
		process.env.PUBLIC_SITE_URL = 'https://app.example.test';
		expect(resolveStage('pr-42', ZONE, appOrigin)).toMatchObject({
			kind: 'preview',
			build: 'preview',
			pullRequest: 42,
			web: { workerName: `${PRODUCT.name}-pr-42` },
			backend: { deployment: { type: 'preview', reference: 'pr-42' } },
			origin: `https://${PRODUCT.name}-pr-42.zone.workers.dev`,
			retain: false,
			outputTail: undefined
		});
	});

	it('builds shape with the production feature set on a preview deployment', () => {
		expect(resolveStage('shape', ZONE, appOrigin)).toMatchObject({
			kind: 'preview',
			build: 'production',
			backend: { deployment: { type: 'preview', reference: 'shape' } },
			retain: false,
			outputTail: 0
		});
	});

	it.each([
		['the production origin', undefined],
		['conflicting production origins', 'https://other.example.test']
	])('gives shape its own Worker origin while the parent holds %s', (_case, siteUrl) => {
		process.env.PUBLIC_SITE_URL = 'https://app.example.test';
		if (siteUrl) process.env.SITE_URL = siteUrl;
		else delete process.env.SITE_URL;
		expect(resolveStage('shape', ZONE, appOrigin)).toMatchObject({
			build: 'production',
			origin: `https://${PRODUCT.name}-shape.zone.workers.dev`
		});
	});

	it.each(['main', 'pr-0', 'pr-1a', 'PR-1', 'shadow-2'])('refuses the stage %s', (name) => {
		expect(() => resolveStage(name, ZONE, appOrigin)).toThrow(/none of prod/);
	});

	it('refuses a production origin that two inputs name differently', () => {
		process.env.PUBLIC_SITE_URL = 'https://one.example.test';
		process.env.SITE_URL = 'https://two.example.test';
		expect(() => resolveStage('prod', ZONE, appOrigin)).toThrow(
			'PUBLIC_SITE_URL (https://one.example.test) conflicts with SITE_URL (https://two.example.test).'
		);
	});

	it('keeps a product stage on its own Worker and production deployment', () => {
		process.env.SITE_URL = 'https://staging.example.test';
		expect(
			resolveStage('staging', ZONE, appOrigin, { ...PRODUCT, stages: ['staging'] })
		).toMatchObject({
			kind: 'production',
			build: 'production',
			web: { workerName: `${PRODUCT.name}-staging` },
			backend: { deployment: { type: 'prod', reference: 'staging' } },
			origin: 'https://staging.example.test',
			retain: true
		});
	});
});

describe('self-hosted stages', () => {
	it('resolves a docker and self-hosted production stage without Cloudflare or Convex Cloud inputs', () => {
		expect(resolveStage('prod', SELF_HOSTED, appOrigin, SELF_HOSTED_PRODUCT)).toEqual({
			name: 'prod',
			kind: 'production',
			build: 'production',
			pullRequest: null,
			web: {
				kind: 'docker',
				endpoint: 'ssh://deploy@host.example.test',
				image: undefined,
				proxy: 'caddy'
			},
			backend: {
				kind: 'selfHosted',
				form: 'external',
				url: 'https://api.example.test',
				siteUrl: 'https://actions.example.test',
				adminKey: expect.anything(),
				internalUrl: undefined
			},
			origin: 'https://app.example.test',
			retain: true,
			outputTail: 0
		});
	});

	it('deploys a web image only by its digest', () => {
		const digest = `registry.example.test/app@sha256:${'a'.repeat(64)}`;
		const pinned = { ...SELF_HOSTED, DEPLOY_WEB_IMAGE: digest };
		expect(resolveStage('prod', pinned, appOrigin, SELF_HOSTED_PRODUCT).web).toMatchObject({
			image: digest
		});
		const tagged = { ...SELF_HOSTED, DEPLOY_WEB_IMAGE: 'registry.example.test/app:latest' };
		expect(() => resolveStage('prod', tagged, appOrigin, SELF_HOSTED_PRODUCT)).toThrow(
			/must name its digest/
		);
	});

	it('keeps the admin key and the instance secret out of the resolved stage text', () => {
		const external = resolveStage('prod', SELF_HOSTED, appOrigin, SELF_HOSTED_PRODUCT);
		const managed = resolveStage('prod', SELF_HOSTED, appOrigin, MANAGED_PRODUCT);
		expect(JSON.stringify([external, managed])).not.toMatch(/admin-key|c{64}/);
	});

	it.each([
		['selfhost', 'docker', 'caddy', { kind: 'selfHosted', form: 'managed' }, 'preview'],
		[
			'selfhost-external',
			'docker',
			'external',
			{ kind: 'selfHosted', form: 'external' },
			'production'
		],
		['selfhost-web', 'docker', 'caddy', { kind: 'cloud' }, 'preview']
	] as const)(
		'resolves the rehearsal %s to %s with its proxy %s',
		(name, web, proxy, backend, build) => {
			expect(resolveStage(name, { ...SELF_HOSTED, ...ZONE }, appOrigin)).toMatchObject({
				kind: 'preview',
				build,
				web: { kind: web, proxy },
				backend,
				origin: 'https://rehearsal.example.test',
				retain: false
			});
		}
	);

	it('takes the instance secret and no admin key for a managed backend', () => {
		const { CONVEX_SELF_HOSTED_ADMIN_KEY: _key, ...managed } = SELF_HOSTED;
		expect(resolveStage('prod', managed, appOrigin, MANAGED_PRODUCT).backend).toMatchObject({
			form: 'managed',
			postgresUrl: undefined
		});
		expect(() =>
			resolveStage(
				'prod',
				{ ...managed, CONVEX_INSTANCE_SECRET: 'short' },
				appOrigin,
				MANAGED_PRODUCT
			)
		).toThrow('CONVEX_INSTANCE_SECRET must be 64 hex characters.');
	});

	it('refuses a plain HTTP backend address outside a rehearsal on a private address', () => {
		expect(() =>
			resolveStage(
				'prod',
				{ ...SELF_HOSTED, CONVEX_SELF_HOSTED_URL: 'http://api.example.test' },
				appOrigin,
				SELF_HOSTED_PRODUCT
			)
		).toThrow('CONVEX_SELF_HOSTED_URL http://api.example.test is plain HTTP');
		expect(() =>
			resolveStage(
				'prod',
				{ ...SELF_HOSTED, CONVEX_SELF_HOSTED_SITE_URL: 'http://10.0.0.5:3211' },
				appOrigin,
				SELF_HOSTED_PRODUCT
			)
		).toThrow('CONVEX_SELF_HOSTED_SITE_URL http://10.0.0.5:3211 is plain HTTP');
	});

	it('requires the Postgres URL only for a product on Postgres', () => {
		const postgres: Product = {
			...MANAGED_PRODUCT,
			backend: { ...MANAGED_PRODUCT.backend, postgres: { requireSsl: true } }
		};
		expect(() => resolveStage('prod', SELF_HOSTED, appOrigin, postgres)).toThrow(
			'CONVEX_POSTGRES_URL is required.'
		);
		const stage = resolveStage(
			'prod',
			{ ...SELF_HOSTED, CONVEX_POSTGRES_URL: 'postgres://db.example.test' },
			appOrigin,
			postgres
		);
		expect(JSON.stringify(stage)).not.toContain('db.example.test');
	});

	it('refuses a managed backend without the stack proxy on a Docker engine', () => {
		const external: Product = { ...MANAGED_PRODUCT, web: { ...PRODUCT.web, proxy: 'external' } };
		const worker: Product = {
			...MANAGED_PRODUCT,
			hosting: {
				...MANAGED_PRODUCT.hosting,
				production: { web: 'cloudflare', backend: 'selfHosted' }
			}
		};
		for (const product of [external, worker])
			expect(() => resolveStage('prod', { ...SELF_HOSTED, ...ZONE }, appOrigin, product)).toThrow(
				'Stage prod runs a managed backend, which needs a docker web target with the caddy proxy.'
			);
	});
});
