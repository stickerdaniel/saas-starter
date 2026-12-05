// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SpawnRequest } from '../process/command-runner';
import { getRequiredVarNames } from '../validate-convex-env';
import { commandHarness, defaultReply, type Reply } from './__fixtures__/execution';
import { afterPush, afterPushOptions } from './after-push';
import { prepare, prepareOptions } from './prepare';

const RUN_KEY = 'prod:team:project|run-key';
const ORIGIN = 'https://app.example.test';
const STORED: Record<string, string> = {
	SITE_URL: ORIGIN,
	CAPABILITY_PROFILE: 'production',
	AUTH_EMAIL: 'noreply@example.com',
	EMAIL_ASSET_URL: 'https://assets.example.com',
	RESEND_API_KEY: 'stored-secret',
	AUTUMN_SECRET_KEY: 'stored-secret',
	OPENROUTER_API_KEY: 'stored-secret'
};

function storedEnv(change: Record<string, string | null>) {
	const values: Record<string, string> = {
		...Object.fromEntries(getRequiredVarNames().map((name) => [name, 'stored-secret'])),
		...STORED
	};
	for (const [name, value] of Object.entries(change)) {
		if (value === null) delete values[name];
		else values[name] = value;
	}
	return (request: SpawnRequest): Reply =>
		request.args[0] === 'convex' && request.args.includes('list')
			? {
					stdout: Object.entries(values)
						.map(([name, value]) => `${name}=${value}`)
						.join('\n')
				}
			: defaultReply(request);
}

function prepareProduction(change: Record<string, string | null>) {
	const env = { CONVEX_DEPLOY_KEY: RUN_KEY };
	const h = commandHarness(env, storedEnv(change));
	const options = prepareOptions(
		['--validate-production', '--key-deployment', '--managed-site-url', ORIGIN],
		env
	);
	const run = prepare(h.execution, {
		...options,
		confectPreflight: async () => ({ added: [], changed: [], removed: [] }),
		exists: () => true
	});
	return { h, run };
}

beforeEach(() => {
	vi.spyOn(console, 'log').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('production validation before the push', () => {
	it.each([
		['without SITE_URL', { SITE_URL: null }],
		['with another stored profile', { CAPABILITY_PROFILE: 'preview' }],
		['with another stored SITE_URL', { SITE_URL: 'https://old.example.test' }]
	])('passes a fetched env %s once the managed values lie over it', async (_case, change) => {
		const { h, run } = prepareProduction(change);
		await expect(run).resolves.toBeUndefined();
		expect(h.events[0]).toBe('bunx convex env list --include-values');
		expect(h.spawn.mock.calls[0]?.[0].env.CONVEX_DEPLOY_KEY).toBe(RUN_KEY);
		expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain('stored-secret');
	});

	it('fails a fetched env that lacks another required name', async () => {
		const { h, run } = prepareProduction({ BETTER_AUTH_SECRET: null });
		await expect(run).rejects.toMatchObject({
			code: 'configuration',
			message: expect.stringContaining('BETTER_AUTH_SECRET')
		});
		expect(h.events).toEqual(['bunx convex env list --include-values']);
	});

	it('refuses the managed values without the production validation', () => {
		expect(() => prepareOptions(['--managed-site-url', ORIGIN], {})).toThrow(
			/only with --validate-production/
		);
	});

	it('refuses a keyed deployment without a deploy key', () => {
		expect(() => prepareOptions(['--validate-production', '--key-deployment'], {})).toThrow(
			/needs CONVEX_DEPLOY_KEY/
		);
	});
});

describe('managed values after the push', () => {
	const env = { CONVEX_DEPLOY_KEY: RUN_KEY };
	const args = ['--key-deployment', '--managed-site-url', ORIGIN];

	it('passes when the stored values equal the managed ones', async () => {
		const h = commandHarness(env, storedEnv({}));
		await expect(afterPush(h.execution, afterPushOptions(args, env))).resolves.toBeUndefined();
		expect(h.events[0]).toBe('bunx convex env list --include-values');
	});

	it.each([
		['SITE_URL', { SITE_URL: 'https://old.example.test' }],
		['CAPABILITY_PROFILE', { CAPABILITY_PROFILE: 'preview' }]
	])('fails when the stored %s differs', async (_name, change) => {
		const h = commandHarness(env, storedEnv(change));
		await expect(afterPush(h.execution, afterPushOptions(args, env))).rejects.toMatchObject({
			code: 'configuration'
		});
	});
});
