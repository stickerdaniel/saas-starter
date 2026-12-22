import { describe, expect, it } from 'bun:test';
import { gateCommands } from './app.ts';
import { resolveStage } from './stage.ts';

const ENV = {
	WORKERS_SUBDOMAIN: 'zone',
	CONVEX_PROJECT_ID: '7',
	DEPLOY_DOCKER_ENDPOINT: 'host=ssh://deploy@host.example.test',
	DEPLOY_ORIGIN: 'https://rehearsal.example.test',
	CONVEX_SELF_HOSTED_URL: 'https://api.example.test',
	CONVEX_SELF_HOSTED_SITE_URL: 'https://actions.example.test',
	CONVEX_SELF_HOSTED_ADMIN_KEY: 'admin-key',
	CONVEX_INSTANCE_SECRET: 'c'.repeat(64)
};

describe('release gates of a stage', () => {
	it.each([
		['requires', 'a preview build on a self-hosted backend', 'selfhost', true],
		['does not require', 'a production build on a self-hosted backend', 'selfhost-external', false],
		['does not require', 'a preview build on Convex Cloud', 'pr-42', false]
	])('%s the admin seed for %s', (_verb, _case, name, required) => {
		const stage = resolveStage(name, ENV, (_kind, platformUrl) => platformUrl);
		expect(gateCommands(stage).afterPush.split(' ').includes('--require-seed')).toBe(required);
	});
});
