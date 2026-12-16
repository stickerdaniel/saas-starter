import { FunctionImpl, GroupImpl } from '../../_generated/server';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { MutationCtx } from '../../_generated/services';
import { eraseJourneyPage, runErasurePage } from './erasure';
import erasure from './erasure.spec';

export default GroupImpl.make(erasure).pipe(
	Layer.provide([
		FunctionImpl.make(erasure, 'continueErasure', (run) =>
			Effect.gen(function* () {
				const ctx = yield* MutationCtx;
				yield* Effect.promise(() => runErasurePage(ctx, run));
				return null;
			})
		),
		FunctionImpl.make(erasure, 'erasePage', (args) =>
			Effect.gen(function* () {
				return yield* eraseJourneyPage(args);
			})
		)
	]),
	GroupImpl.finalize
);
