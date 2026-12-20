import { afterEach, describe, expect, it } from 'bun:test';
import { appOrigin } from './app.ts';
import { PRODUCT, type Product } from './product.ts';
import { deployableTargets, resolveStage } from './stage.ts';

const ZONE = { WORKERS_SUBDOMAIN: 'zone', CONVEX_PROJECT_ID: '7' };
const SELF_HOSTED = {
	DEPLOY_DOCKER_ENDPOINT: 'ssh://deploy@host.example.test',
	DEPLOY_ORIGIN: 'https://rehearsal.example.test/',
	SITE_URL: 'https://app.example.test/',
	CONVEX_SELF_HOSTED_URL: 'https://api.example.test/',
	CONVEX_SELF_HOSTED_SITE_URL: 'https://actions.example.test',
	CONVEX_SELF_HOSTED_ADMIN_KEY: 'admin-key'
};
const SELF_HOSTED_PRODUCT: Product = {
	...PRODUCT,
	hosting: {
		production: { web: 'docker', backend: 'selfHosted' },
		preview: PRODUCT.hosting.preview
	},
	stages: ['eu']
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
			web: { kind: 'docker', endpoint: 'ssh://deploy@host.example.test', image: undefined },
			backend: {
				kind: 'selfHosted',
				url: 'https://api.example.test',
				siteUrl: 'https://actions.example.test',
				adminKey: expect.anything()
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

	it('keeps the admin key out of the resolved stage text', () => {
		const stage = resolveStage('prod', SELF_HOSTED, appOrigin, SELF_HOSTED_PRODUCT);
		expect(JSON.stringify(stage)).not.toContain('admin-key');
	});

	it.each([
		['selfhost', 'docker', 'selfHosted', 'preview'],
		['selfhost-external', 'docker', 'selfHosted', 'production'],
		['selfhost-web', 'docker', 'cloud', 'preview']
	] as const)('resolves the rehearsal %s to %s and %s', (name, web, backend, build) => {
		expect(resolveStage(name, { ...SELF_HOSTED, ...ZONE }, appOrigin)).toMatchObject({
			kind: 'preview',
			build,
			web: { kind: web },
			backend: { kind: backend },
			origin: 'https://rehearsal.example.test',
			retain: false
		});
	});

	it('refuses to deploy a self-hosted backend before its target exists', () => {
		const stage = resolveStage('selfhost', SELF_HOSTED, appOrigin);
		expect(() => deployableTargets(stage)).toThrow(
			'Stage selfhost targets docker and selfHosted: not deployable yet.'
		);
	});

	it('deploys a Docker web target on a Convex Cloud backend', () => {
		const stage = resolveStage('selfhost-web', { ...SELF_HOSTED, ...ZONE }, appOrigin);
		expect(deployableTargets(stage)).toMatchObject({
			web: { kind: 'docker', endpoint: SELF_HOSTED.DEPLOY_DOCKER_ENDPOINT },
			backend: { kind: 'cloud', deployment: { type: 'preview', reference: 'selfhost-web' } }
		});
	});
});
