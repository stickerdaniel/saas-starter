import { FunctionImpl, GroupImpl } from '../../_generated/server';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import RequireAdminImpl from '../../middleware/RequireAdmin.impl';
import {
	countAwaitingResponse,
	readAdmins,
	readInternalNotes,
	readMessageRoutes,
	readMessages,
	readThreadDetails,
	readThreadsPage
} from './queries';
import queries from './queries.spec';

export default GroupImpl.make(queries).pipe(
	Layer.provide([
		FunctionImpl.make(queries, 'getAwaitingResponseCount', () =>
			Effect.gen(function* () {
				return yield* countAwaitingResponse;
			})
		),
		FunctionImpl.make(queries, 'getThreadForAdmin', (args) =>
			Effect.gen(function* () {
				return yield* readThreadDetails(args);
			})
		),
		FunctionImpl.make(queries, 'listAdmins', () =>
			Effect.gen(function* () {
				return yield* readAdmins;
			})
		),
		FunctionImpl.make(queries, 'listInternalUserNotes', (args) =>
			Effect.gen(function* () {
				return yield* readInternalNotes(args);
			})
		),
		FunctionImpl.make(queries, 'listMessageRoutesForAdmin', (args) =>
			Effect.gen(function* () {
				return yield* readMessageRoutes(args);
			})
		),
		FunctionImpl.make(queries, 'listMessagesForAdmin', (args) =>
			Effect.gen(function* () {
				return yield* readMessages(args);
			})
		),
		FunctionImpl.make(queries, 'listThreadsForAdmin', (args) =>
			Effect.gen(function* () {
				return yield* readThreadsPage(args);
			})
		)
	]),
	Layer.provide(RequireAdminImpl),
	GroupImpl.finalize
);
