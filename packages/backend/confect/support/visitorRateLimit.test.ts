// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest } from 'convex-test';
import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components, internal } from '../../convex/_generated/api';
import schema from '../../convex/schema';
import authSchema from '../../convex-components/betterAuth/schema';
import { preloadComponent } from '../convexComponents.fixtures';
import { convexModules, preloadModules } from '../convexTest.modules';
import { signInAs } from '../sessions.fixtures';
import { SUPPORT_ERROR_CODES } from './errors';

const betterAuthModules = await preloadModules(
	import.meta.glob('../../convex-components/betterAuth/**/*.ts')
);
const agentComponent = await preloadComponent.agent();
const rateLimiterComponent = await preloadComponent.rateLimiter();

const harness = () => {
	const t = convexTest(schema, convexModules);
	t.registerComponent('betterAuth', authSchema, betterAuthModules);
	agentComponent.register(t);
	rateLimiterComponent.register(t);
	return t;
};
type Harness = ReturnType<typeof harness>;
type Caller = Awaited<ReturnType<typeof signInAs>>['caller'];

const outcome = (call: Promise<unknown>) =>
	call.then(
		() => 'ok',
		(error: unknown) =>
			error instanceof ConvexError ? (error.data as { code: string }).code : String(error)
	);

const actions = [
	{
		name: 'thread creation',
		own: 5,
		shared: 30,
		run: (caller: Caller) => caller.mutation(api.support.threads.createThread, {})
	},
	{
		name: 'file upload',
		own: 3,
		shared: 10,
		run: (caller: Caller) => caller.mutation(internal.support.files.authorizeUpload, {})
	},
	{
		name: 'attachment preview',
		own: 10,
		shared: 30,
		run: (caller: Caller) => caller.mutation(internal.support.files.checkPreviewAccess, {})
	}
];
type Action = (typeof actions)[number];

async function attempts(action: Action, caller: Caller, count: number) {
	const outcomes = [];
	for (let index = 0; index < count; index++) outcomes.push(await outcome(action.run(caller)));
	return outcomes;
}

const visitor = async (t: Harness) => (await signInAs(t, 'visitor')).caller;

const seedLegacyThread = (t: Harness, userId: string) =>
	t.run(async (ctx) => {
		const { _id: threadId } = await ctx.runMutation(components.agent.threads.createThread, {
			userId
		});
		await ctx.db.insert('supportThreads', {
			threadId,
			userId,
			status: 'open',
			createdAt: 1,
			updatedAt: 2
		});
	});

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	vi.stubEnv('SITE_URL', 'https://visitor-rate-limit.test');
	vi.stubEnv('BETTER_AUTH_SECRET', 'visitor-rate-limit-test-secret-value');
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
});

describe.each(actions)('visitor limits on $name', (action) => {
	it('run out for each visitor on its own', async () => {
		const t = harness();
		const ownBurst = [...Array(action.own).fill('ok'), 'RATE_LIMITED'];

		expect(await attempts(action, await visitor(t), action.own + 1)).toEqual(ownBurst);
		expect(await attempts(action, await visitor(t), action.own + 1)).toEqual(ownBurst);
	});

	it('share one cap across visitors and leave accounts out of it', async () => {
		const t = harness();
		for (let spent = 0; spent < action.shared; spent += action.own) {
			const burst = Math.min(action.own, action.shared - spent);
			expect(await attempts(action, await visitor(t), burst)).not.toContain('RATE_LIMITED');
		}

		expect(await outcome(action.run(await visitor(t)))).toBe('RATE_LIMITED');
		expect(await outcome(action.run((await signInAs(t, 'account')).caller))).toBe('ok');
	});
});

describe('attachment previews without a session', () => {
	it('are refused and leave the shared cap to visitors', async () => {
		const t = harness();
		const preview = actions[2]!;

		expect(new Set(await attempts(preview, t as unknown as Caller, preview.shared + 1))).toEqual(
			new Set([SUPPORT_ERROR_CODES.authenticationRequired])
		);
		expect(await outcome(preview.run(await visitor(t)))).toBe('ok');
	});
});

describe('visitor thread limits', () => {
	it('stay with the visitor session when it claims other anon_ ids', async () => {
		const t = harness();
		const caller = await visitor(t);
		await attempts(actions[0]!, caller, actions[0]!.own);

		for (let index = 0; index < 3; index++) {
			const legacyUserId = `anon_${crypto.randomUUID()}`;
			await seedLegacyThread(t, legacyUserId);
			await caller.mutation(api.support.migration.claimLegacyThreads, { legacyUserId });
			expect(await outcome(actions[0]!.run(caller))).toBe('RATE_LIMITED');
		}
	});
});
