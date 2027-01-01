import * as Effect from 'effect/Effect';
import { components } from '../convex/_generated/api';
import type { Id } from '../convex/_generated/dataModel';
import type { QueryCtx } from '../convex/_generated/server';
import { MutationCtx } from './_generated/services';

const TURN_PAGE_SIZE = 30;

type LostJobState = 'pending' | 'inProgress' | 'canceled' | 'failed' | 'missing';

export async function readTurnRows(
	ctx: Pick<QueryCtx, 'runQuery'>,
	turn: { threadId: string; promptMessageId: string }
) {
	const [prompt] = await ctx.runQuery(components.agent.messages.getMessagesByIds, {
		messageIds: [turn.promptMessageId]
	});
	if (!prompt) return [];
	const latest = await ctx.runQuery(components.agent.messages.listMessagesByThreadId, {
		threadId: turn.threadId,
		order: 'desc',
		upToAndIncludingMessageId: turn.promptMessageId,
		paginationOpts: { numItems: TURN_PAGE_SIZE, cursor: null }
	});
	return latest.page.filter((row) => row.order === prompt.order);
}

export const watchReplyJob = <E1, R1, E2, R2, E3 = never, R3 = never>(
	watch: { jobId: Id<'_scheduled_functions'>; checksLeft: number },
	on: {
		running: (checksLeft: number) => Effect.Effect<void, E1, R1>;
		lost: (state: LostJobState) => Effect.Effect<void, E2, R2>;
		succeeded?: Effect.Effect<void, E3, R3>;
	}
) =>
	Effect.gen(function* () {
		const ctx = yield* MutationCtx;
		const job = yield* Effect.promise(() => ctx.db.system.get('_scheduled_functions', watch.jobId));
		const state = job?.state.kind ?? 'missing';
		if (state === 'success') {
			if (on.succeeded) yield* on.succeeded;
			return;
		}
		if ((state === 'pending' || state === 'inProgress') && watch.checksLeft > 0) {
			yield* on.running(watch.checksLeft - 1);
			return;
		}
		yield* on.lost(state);
	});
