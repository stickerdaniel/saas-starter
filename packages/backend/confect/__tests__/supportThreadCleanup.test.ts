// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components } from '../../convex/_generated/api';
import { preloadComponent } from '../convexComponents.fixtures';
import { convexModules } from '../convexTest.modules';
import schema from '../../convex/schema';

// A real backend fails the cleanup on OCC when it reads the deltas of a reply
// that is still streaming. convex-test runs one transaction at a time, so the
// test checks what prevents the conflict: the cleanup stops the stream and
// leaves its deltas to a later transaction.
const secret = 'test-secret';
const agentComponent = await preloadComponent.agent();

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubEnv('AUTH_E2E_TEST_SECRET', secret);
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
});

function createHarness() {
	const t = convexTest(schema, convexModules);
	agentComponent.register(t);
	return t;
}

const delta = (streamId: string, start: number) => ({
	streamId,
	start,
	end: start + 1,
	parts: [{ type: 'text-delta', id: 'reply', delta: 'word ' }]
});

describe('support thread cleanup', () => {
	it('stops a streaming reply before the thread is deleted', async () => {
		const t = createHarness();
		const { threadId, streamId } = await t.run(async (ctx) => {
			const { _id: threadId } = await ctx.runMutation(components.agent.threads.createThread, {});
			await ctx.runMutation(components.agent.messages.addMessages, {
				threadId,
				messages: [{ message: { role: 'user', content: 'The plan comparison does not load' } }]
			});
			const streamId = await ctx.runMutation(components.agent.streams.create, {
				threadId,
				order: 0,
				stepOrder: 1
			});
			await ctx.runMutation(components.agent.streams.addDelta, delta(streamId, 0));
			await ctx.db.insert('supportThreads', {
				threadId,
				userId: 'anon_cleanup',
				status: 'open',
				createdAt: 1,
				updatedAt: 1
			});
			return { threadId, streamId };
		});

		await t.mutation(api.tests.cleanupAnonymousSupportThreads, { secret, threadIds: [threadId] });

		const afterCleanup = await t.run(async (ctx) => ({
			accepted: await ctx.runMutation(components.agent.streams.addDelta, delta(streamId, 1)),
			deltas: await ctx.runQuery(components.agent.streams.listDeltas, {
				threadId,
				cursors: [{ streamId, cursor: 0 }]
			}),
			supportThreads: await ctx.db.query('supportThreads').take(10)
		}));
		expect(afterCleanup.accepted).toBe(false);
		expect(afterCleanup.deltas).toHaveLength(1);
		expect(afterCleanup.supportThreads).toEqual([]);

		await t.finishAllScheduledFunctions(vi.runAllTimers);
		const thread = await t.run((ctx) =>
			ctx.runQuery(components.agent.threads.getThread, { threadId })
		);
		expect(thread).toBeNull();
	});
});
