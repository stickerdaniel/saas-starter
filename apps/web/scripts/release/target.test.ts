import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { commandHarness, defaultReply } from './__fixtures__/execution';
import { afterPush, afterPushOptions } from './after-push';
import { prepareOptions } from './prepare';
import { onTarget } from './target';

const WEB_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SELF_HOSTED = {
	CONVEX_SELF_HOSTED_URL: 'https://convex.example.test',
	CONVEX_SELF_HOSTED_ADMIN_KEY: 'self-hosted|admin-key'
};

describe('gate targets', () => {
	it.each(['CONVEX_DEPLOY_KEY', 'CONVEX_DEPLOYMENT_TOKEN', 'CONVEX_DEPLOYMENT'])(
		'runs the gates after the push on a self-hosted backend with %s blanked',
		async (selector) => {
			const env = { ...SELF_HOSTED, [selector]: 'prod:inherited|selector' };
			const h = commandHarness(env, defaultReply);
			await afterPush(h.execution, afterPushOptions([], env));
			const [request] = h.spawn.mock.calls.map(([spawned]) => spawned);
			expect(request?.args).toEqual(['convex', 'run', 'aiChat/activityMigration:start']);
			expect(request?.cwd).toBe(WEB_ROOT);
			expect(request?.env).toMatchObject({
				...SELF_HOSTED,
				CONVEX_DEPLOY_KEY: '',
				CONVEX_DEPLOYMENT_TOKEN: '',
				CONVEX_DEPLOYMENT: ''
			});
		}
	);

	it('selects the hosted deployment the arguments name', async () => {
		const env = { CONVEX_DEPLOY_KEY: 'preview:team:project|key' };
		const h = commandHarness(env, defaultReply);
		await afterPush(h.execution, afterPushOptions(['--deployment-name', 'preview-backend'], env));
		expect(h.events).toEqual([
			'bunx convex run --deployment-name preview-backend aiChat/activityMigration:start',
			'bunx convex run --deployment-name preview-backend organizations/provisioningMigration:start',
			'bunx convex run --deployment-name preview-backend visitors/sessionDataMigration:start',
			'bunx convex run --deployment-name preview-backend support/searchTextMigration:start'
		]);
		const [request] = h.spawn.mock.calls.map(([spawned]) => spawned);
		expect(request?.cwd).toBe(WEB_ROOT);
		expect(request?.env.CONVEX_DEPLOY_KEY).toBe('preview:team:project|key');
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

	it.each([['--prod'], ['--deployment-name', 'preview-backend']])(
		'refuses a hosted selector %s beside a self-hosted backend',
		(...args) => {
			expect(() => afterPushOptions(args, SELF_HOSTED)).toThrow(
				expect.objectContaining({ code: 'configuration' })
			);
		}
	);

	it('validates the production profile on the self-hosted backend the environment names', () => {
		expect(prepareOptions(['--validate-production'], SELF_HOSTED).production).toEqual({
			kind: 'selfHosted',
			url: SELF_HOSTED.CONVEX_SELF_HOSTED_URL,
			adminKey: SELF_HOSTED.CONVEX_SELF_HOSTED_ADMIN_KEY
		});
	});

	it('refuses a self-hosted target without its admin key', () => {
		expect(() =>
			prepareOptions(['--validate-production'], {
				CONVEX_SELF_HOSTED_URL: 'https://convex.example.test'
			})
		).toThrow(expect.objectContaining({ code: 'configuration' }));
	});

	it('keeps the self-hosted admin key out of a failed command diagnostic', async () => {
		const h = commandHarness({}, () => ({
			exitCode: 1,
			stderr: `rejected ${SELF_HOSTED.CONVEX_SELF_HOSTED_ADMIN_KEY}`
		}));
		const result = await onTarget(h.execution, {
			kind: 'selfHosted',
			url: SELF_HOSTED.CONVEX_SELF_HOSTED_URL,
			adminKey: SELF_HOSTED.CONVEX_SELF_HOSTED_ADMIN_KEY
		}).run({ command: 'bunx', args: ['convex', 'env', 'list'], output: 'capture' });
		expect(result.ok).toBe(false);
		expect(result.diagnostic).toContain('rejected [REDACTED]');
		expect(result.diagnostic).not.toContain(SELF_HOSTED.CONVEX_SELF_HOSTED_ADMIN_KEY);
	});
});
