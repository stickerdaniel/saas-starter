import { afterEach, describe, expect, it } from 'bun:test';
import { appOrigin } from './app.ts';
import { resolveStage } from './stage.ts';

const ZONE = { productName: 'saas-starter', workersSubdomain: 'zone' };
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
			workerName: 'saas-starter',
			platformUrl: 'https://saas-starter.zone.workers.dev',
			origin: 'https://app.example.test',
			convex: { type: 'prod' },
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
			workerName: 'saas-starter-pr-42',
			origin: 'https://saas-starter-pr-42.zone.workers.dev',
			convex: { type: 'preview', reference: 'pr-42' },
			retain: false,
			outputTail: undefined
		});
	});

	it('builds shape with the production feature set on a preview deployment', () => {
		expect(resolveStage('shape', ZONE, appOrigin)).toMatchObject({
			kind: 'preview',
			build: 'production',
			convex: { type: 'preview', reference: 'shape' },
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
			origin: 'https://saas-starter-shape.zone.workers.dev'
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
});
