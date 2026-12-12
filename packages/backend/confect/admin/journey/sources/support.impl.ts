import { FunctionImpl, GroupImpl } from '../../../_generated/server';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { readSupport } from './support';
import support from './support.spec';

export default GroupImpl.make(support).pipe(
	Layer.provide([
		FunctionImpl.make(support, 'read', (request) =>
			Effect.gen(function* () {
				return yield* readSupport(request);
			})
		)
	]),
	GroupImpl.finalize
);
