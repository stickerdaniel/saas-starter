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
import {
	countRecipients,
	findRecipientsLastPage,
	journeyRecipients,
	listRecipients,
	recipientsForType
} from './queries';
import index from './index.spec';

export default GroupImpl.make(index).pipe(
	Layer.provide([
		FunctionImpl.make(index, 'addCustomEmail', (args) =>
			Effect.gen(function* () {
				return yield* addCustomRecipient(args.email);
			})
		),
		FunctionImpl.make(index, 'getJourneyRecipients', (args) =>
			Effect.gen(function* () {
				return yield* journeyRecipients(args.type);
			})
		),
		FunctionImpl.make(index, 'getNotificationRecipientCount', (args) =>
			Effect.gen(function* () {
				return yield* countRecipients(args);
			})
		),
		FunctionImpl.make(index, 'getRecipientsForNotificationType', (args) =>
			Effect.gen(function* () {
				return yield* recipientsForType(args.type);
			})
		),
		FunctionImpl.make(index, 'listNotificationRecipients', (args) =>
			Effect.gen(function* () {
				return yield* listRecipients(args);
			})
		),
		FunctionImpl.make(index, 'removeCustomEmail', (args) =>
			Effect.gen(function* () {
				return yield* removeCustomRecipient(args.email);
			})
		),
		FunctionImpl.make(index, 'resolveNotificationRecipientsLastPage', (args) =>
			Effect.gen(function* () {
				return yield* findRecipientsLastPage(args);
			})
		),
		FunctionImpl.make(index, 'syncAllAdminPreferences', () =>
			Effect.gen(function* () {
				return yield* syncAllAdmins;
			})
		),
		FunctionImpl.make(index, 'updatePreference', (args) =>
			Effect.gen(function* () {
				return yield* updateOnePreference(args);
			})
		),
		FunctionImpl.make(index, 'updatePreferences', (args) =>
			Effect.gen(function* () {
				return yield* updateManyPreferences(args);
			})
		)
	]),
	Layer.provide(RequireAdminImpl),
	GroupImpl.finalize
);
