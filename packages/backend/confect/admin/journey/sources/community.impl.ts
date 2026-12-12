import { FunctionImpl, GroupImpl } from '../../../_generated/server';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { readCommunity } from './community';
import community from './community.spec';

export default GroupImpl.make(community).pipe(
	Layer.provide([
		FunctionImpl.make(community, 'read', (request) =>
			Effect.gen(function* () {
				return yield* readCommunity(request);
			})
		)
	]),
	GroupImpl.finalize
);
