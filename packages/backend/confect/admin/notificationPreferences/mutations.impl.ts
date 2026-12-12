import { FunctionImpl, GroupImpl } from '../../_generated/server';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import RequireAdminImpl from '../../middleware/RequireAdmin.impl';
import {
	addCustomRecipient,
	removeCustomRecipient,
	syncAllAdmins,
	updateManyPreferences,
	updateOnePreference
} from './mutations';
import mutations from './mutations.spec';

export default GroupImpl.make(mutations).pipe(
	Layer.provide([
		FunctionImpl.make(mutations, 'addCustomEmail', (args) =>
			Effect.gen(function* () {
				return yield* addCustomRecipient(args.email);
			})
		),
		FunctionImpl.make(mutations, 'removeCustomEmail', (args) =>
			Effect.gen(function* () {
				return yield* removeCustomRecipient(args.email);
			})
		),
		FunctionImpl.make(mutations, 'syncAllAdminPreferences', () =>
			Effect.gen(function* () {
				return yield* syncAllAdmins;
			})
		),
		FunctionImpl.make(mutations, 'updatePreference', (args) =>
			Effect.gen(function* () {
				return yield* updateOnePreference(args);
			})
		),
		FunctionImpl.make(mutations, 'updatePreferences', (args) =>
			Effect.gen(function* () {
				return yield* updateManyPreferences(args);
			})
		)
	]),
	Layer.provide(RequireAdminImpl),
	GroupImpl.finalize
);
