import type { MutationCtx } from '../../convex/_generated/server';

/**
 * A fork's own closure step. The closing mutation awaits each hook in order,
 * after `closedAt` is written and in the same transaction, once per committed
 * closure. A hook that throws rolls back the whole closure. Network work goes
 * into a job the hook schedules, and that job must be idempotent. A hook that
 * walks many rows schedules its own paged job. Cleanup passes, reopen and
 * deletion run no hook.
 */
export type AccountClosureHook = (
	ctx: MutationCtx,
	account: { userId: string; closedAt: number }
) => Promise<void>;

export const accountClosureHooks: readonly AccountClosureHook[] = [];
