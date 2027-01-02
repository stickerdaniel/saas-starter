import { FunctionImpl, GroupImpl } from './_generated/server';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { projectCapabilityUsability } from '../shared/dev/features';
import { availableOAuthProviders } from './capabilities';
import capabilities from './capabilities.spec';
import { getCapabilityConfigurations } from './env';

export default GroupImpl.make(capabilities).pipe(
	Layer.provide([
		FunctionImpl.make(capabilities, 'getUsability', () =>
			Effect.gen(function* () {
				return yield* Effect.sync(() => projectCapabilityUsability(getCapabilityConfigurations()));
			})
		),
		FunctionImpl.make(capabilities, 'getAvailableOAuthProviders', () =>
			Effect.gen(function* () {
				return yield* availableOAuthProviders;
			})
		)
	]),
	GroupImpl.finalize
);
