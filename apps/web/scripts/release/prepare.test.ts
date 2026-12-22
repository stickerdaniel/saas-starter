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

const PERMISSION_DENIED = (request: SpawnRequest): Reply =>
	request.args[0] === 'convex' && request.args.includes('list')
		? { exitCode: 1, stderr: 'deployment:env:view forbidden' }
		: defaultReply(request);

const MANAGED_PRODUCTION = [
	'--validate-production',
	'--key-deployment',
	'--managed-site-url',
	ORIGIN
] as const;

function prepareProduction(
	change: Record<string, string | null>,
	args: readonly string[] = MANAGED_PRODUCTION,
	respond = storedEnv(change)
) {
	const env = { CONVEX_DEPLOY_KEY: RUN_KEY };
	const h = commandHarness(env, respond);
	const options = prepareOptions(args, env);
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

	it.each([
		['a keyed', MANAGED_PRODUCTION],
		['the production', ['--validate-production', '--managed-site-url', ORIGIN]]
	])('fails before the push when %s key cannot list the env', async (_target, args) => {
		const { h, run } = prepareProduction({}, args, PERMISSION_DENIED);
		await expect(run).rejects.toMatchObject({
			code: 'configuration',
			message: expect.stringContaining('cannot list the Convex environment')
		});
		expect(h.events).toEqual([expect.stringMatching(/^bunx convex env list --include-values/)]);
	});

	it('keeps the skip of the production validation without managed values', async () => {
		const { h, run } = prepareProduction({}, ['--validate-production'], PERMISSION_DENIED);
		await expect(run).resolves.toBeUndefined();
		expect(h.events[0]).toBe('bunx convex env list --include-values --prod');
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

describe('keyed preview gate after the push', () => {
	const env = { CONVEX_DEPLOY_KEY: RUN_KEY };
	const args = ['--key-deployment', '--preview-site-url', ORIGIN];

	it('fails when the key cannot list the env', async () => {
		const h = commandHarness(env, PERMISSION_DENIED);
		await expect(afterPush(h.execution, afterPushOptions(args, env))).rejects.toMatchObject({
			code: 'configuration',
			message: expect.stringContaining('cannot list the Convex environment')
		});
		expect(h.events.some((event) => event.includes('ensurePreviewAdmin'))).toBe(false);
	});
});

describe('preview admin seed after the push', () => {
	const selfHosted = {
		CONVEX_SELF_HOSTED_URL: 'https://convex.example.test',
		CONVEX_SELF_HOSTED_ADMIN_KEY: 'self-hosted|admin-key'
	};
	const args = ['--preview-site-url', ORIGIN];
	const failingSeed = (request: SpawnRequest): Reply =>
		request.args.includes('previewDev:ensurePreviewAdmin')
			? { exitCode: 1, stderr: 'the seed function died' }
			: storedEnv({ CAPABILITY_PROFILE: 'preview' })(request);

	it('stops the release on a failed seed that is required', async () => {
		const h = commandHarness(selfHosted, failingSeed);
		await expect(
			afterPush(h.execution, afterPushOptions([...args, '--require-seed'], selfHosted))
		).rejects.toMatchObject({
			code: 'command_failed',
			message: expect.stringContaining('PREVIEW_ADMIN_PASSWORD')
		});
		expect(h.events.at(-1)).toContain('previewDev:ensurePreviewAdmin');
	});

	it('runs the migrations after a required seed that succeeded', async () => {
		const h = commandHarness(selfHosted, storedEnv({ CAPABILITY_PROFILE: 'preview' }));
		await expect(
			afterPush(h.execution, afterPushOptions([...args, '--require-seed'], selfHosted))
		).resolves.toBeUndefined();
		expect(h.events.at(-1)).toContain('organizations/provisioningMigration:start');
	});

	it('warns about a failed seed that is not required and finishes the release', async () => {
		const env = { CONVEX_DEPLOY_KEY: RUN_KEY };
		const h = commandHarness(env, failingSeed);
		await expect(
			afterPush(h.execution, afterPushOptions(['--key-deployment', ...args], env))
		).resolves.toBeUndefined();
		expect(vi.mocked(console.warn).mock.calls.flat().join('\n')).toContain(
			'Preview admin seeding failed (non-blocking)'
		);
		expect(h.events.at(-1)).toContain('organizations/provisioningMigration:start');
	});

	it('seeds again after a transient failure', async () => {
		let seeds = 0;
		const h = commandHarness(selfHosted, (request) =>
			request.args.includes('previewDev:ensurePreviewAdmin') && ++seeds === 1
				? {
						exitCode: 1,
						stderr:
							'✖ Failed to run function "previewDev:ensurePreviewAdmin":\nError: {"code":"TooManyConcurrentRequests","message":"Too many concurrent requests."}\n'
					}
				: storedEnv({ CAPABILITY_PROFILE: 'preview' })(request)
		);
		await expect(
			afterPush(h.execution, afterPushOptions([...args, '--require-seed'], selfHosted))
		).resolves.toBeUndefined();
		expect(seeds).toBe(2);
	});

	it('refuses to require a seed outside a preview', () => {
		expect(() => afterPushOptions(['--require-seed'], selfHosted)).toThrow(
			/only with --preview-site-url/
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
