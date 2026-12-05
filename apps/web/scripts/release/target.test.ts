import { describe, expect, it } from 'vitest';
import { commandHarness, defaultReply } from './__fixtures__/execution';
import { afterPush, afterPushOptions } from './after-push';
import { prepareOptions } from './prepare';

describe('gate targets', () => {
	it('runs the gates after the push on a self-hosted backend without a deploy key', async () => {
		const env = {
			CONVEX_DEPLOY_KEY: 'prod:shell|key',
			CONVEX_SELF_HOSTED_URL: 'https://convex.example.test',
			CONVEX_SELF_HOSTED_ADMIN_KEY: 'admin-key'
		};
		const h = commandHarness(env, defaultReply);
		await afterPush(h.execution, afterPushOptions([], env));
		const [request] = h.spawn.mock.calls.map(([spawned]) => spawned);
		expect(request?.args).toEqual(['convex', 'run', 'aiChat/activityMigration:start']);
		expect(request?.env).toMatchObject({
			CONVEX_SELF_HOSTED_URL: 'https://convex.example.test',
			CONVEX_SELF_HOSTED_ADMIN_KEY: 'admin-key'
		});
		expect(request?.env).not.toHaveProperty('CONVEX_DEPLOY_KEY');
	});

	it('selects the hosted deployment the arguments name', async () => {
		const env = { CONVEX_DEPLOY_KEY: 'preview:team:project|key' };
		const h = commandHarness(env, defaultReply);
		await afterPush(h.execution, afterPushOptions(['--deployment-name', 'preview-backend'], env));
		expect(h.events).toEqual([
			'bunx convex run --deployment-name preview-backend aiChat/activityMigration:start'
		]);
		expect(h.spawn.mock.calls[0]?.[0].env.CONVEX_DEPLOY_KEY).toBe('preview:team:project|key');
	});

	it.each([
		['no deployment', []],
		['two deployments', ['--prod', '--deployment-name', 'preview-backend']],
		['an unknown argument', ['--prod', '--preview']]
	])('refuses a hosted target with %s', (_case, args) => {
		expect(() => afterPushOptions(args, {})).toThrow(
			expect.objectContaining({ code: 'configuration' })
		);
	});

	it('refuses a self-hosted target without its admin key', () => {
		expect(() =>
			prepareOptions(['--validate-production'], {
				CONVEX_SELF_HOSTED_URL: 'https://convex.example.test'
			})
		).toThrow(expect.objectContaining({ code: 'configuration' }));
	});
});
