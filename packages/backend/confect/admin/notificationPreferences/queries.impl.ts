import { FunctionImpl, GroupImpl } from '../../_generated/server';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import RequireAdminImpl from '../../middleware/RequireAdmin.impl';
import {
	countRecipients,
	findRecipientsLastPage,
	journeyRecipients,
	listRecipients,
	recipientsForType
} from './queries';
import queries from './queries.spec';

export default GroupImpl.make(queries).pipe(
	Layer.provide([
		FunctionImpl.make(queries, 'getJourneyRecipients', (args) =>
			Effect.gen(function* () {
				return yield* journeyRecipients(args.type);
			})
		),
		FunctionImpl.make(queries, 'getNotificationRecipientCount', (args) =>
			Effect.gen(function* () {
				return yield* countRecipients(args);
			})
		),
		FunctionImpl.make(queries, 'getRecipientsForNotificationType', (args) =>
			Effect.gen(function* () {
				return yield* recipientsForType(args.type);
			})
		),
		FunctionImpl.make(queries, 'listNotificationRecipients', (args) =>
			Effect.gen(function* () {
				return yield* listRecipients(args);
			})
		),
		FunctionImpl.make(queries, 'resolveNotificationRecipientsLastPage', (args) =>
			Effect.gen(function* () {
				return yield* findRecipientsLastPage(args);
			})
		)
	]),
	Layer.provide(RequireAdminImpl),
	GroupImpl.finalize
);
