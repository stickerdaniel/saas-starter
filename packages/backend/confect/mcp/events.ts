import * as Clock from 'effect/Clock';
import * as Data from 'effect/Data';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import * as McpSchema from 'effect/ai/McpSchema';
import * as McpServer from 'effect/ai/McpServer';
import * as Tool from 'effect/ai/Tool';
import type * as HttpServerRequest from 'effect/http/HttpServerRequest';
import * as HttpServerResponse from 'effect/http/HttpServerResponse';
import type { Unauthenticated } from '../../shared/effect/errors';
import { MCP_SERVER } from '../../shared/mcp/server';
import type refs from '../_generated/refs';
import type { QueryRunner } from '../_generated/services';
import { McpAccess, type McpPrincipal } from './access';
import { EventPosition } from './position';

export const EVENTS_EXTENSION = 'io.modelcontextprotocol/events';

/**
 * Convex stamps `Date.now()` and `_creationTime` when a transaction starts and shows its rows when
 * it commits. A mutation runs for at most 1 s of user code and 15 s of database time, so every row
 * stamped before `now - SETTLE_TIME` is visible.
 */
export const SETTLE_TIME = Duration.seconds(20);
export const POLL_INTERVAL = Duration.seconds(15);
export const MAX_REPLAY = Duration.hours(24);
export const MAX_EVENTS = 50;
export const MAX_ANSWER_BYTES = 65_536;
export const MAX_INTENT_LENGTH = 500;

export type EventWindow = {
	readonly after: EventPosition;
	readonly before: number;
	readonly limit: number;
};

/** `next` is where the following page starts, `null` once the window is read to its end. */
type EventPage<Payload> = {
	readonly events: ReadonlyArray<{
		readonly position: EventPosition;
		readonly eventId: string;
		readonly data: Payload;
	}>;
	readonly next: EventPosition | null;
};

class InvalidArguments extends Data.TaggedError('InvalidArguments')<{ readonly message: string }> {}

type Fields = Readonly<Record<string, Schema.Codec<unknown, unknown>>> & {
	readonly intent?: never;
};

type Functions = typeof refs;

export type McpEvent = {
	readonly name: string;
	readonly reads: Tool.Any;
	readonly descriptor: Readonly<Record<string, unknown>>;
	readonly poll: (
		functions: Functions,
		args: unknown,
		window: EventWindow | undefined
	) => Effect.Effect<
		EventPage<unknown>,
		InvalidArguments | Unauthenticated,
		McpPrincipal | QueryRunner
	>;
};

const Intent = {
	intent: Schema.optionalKey(
		Schema.String.check(Schema.isMaxLength(MAX_INTENT_LENGTH)).annotate({
			description: 'Why you subscribe. Every event returns this text.'
		})
	)
};

const decodeIntent = Schema.decodeUnknownEffect(Schema.Struct(Intent));

const invalidArguments = (error: Schema.SchemaError) =>
	new InvalidArguments({ message: error.message });

/**
 * Declares an event type. `reads` names the tool that returns the same data: whoever may not call
 * that tool neither sees the event type nor receives its events.
 */
export const defineEvent = <const Arguments extends Fields, const Payload extends Fields>(event: {
	readonly name: string;
	readonly title: string;
	readonly description: string;
	readonly reads: Tool.Any;
	readonly arguments: Arguments;
	readonly payload: Payload;
	readonly poll: (
		functions: Functions,
		args: Schema.Struct<Arguments>['Type'],
		window: EventWindow
	) => Effect.Effect<
		EventPage<Schema.Struct<Payload>['Type']>,
		Unauthenticated,
		McpPrincipal | QueryRunner
	>;
}): McpEvent => {
	const decodeArguments = Schema.decodeUnknownEffect(Schema.Struct(event.arguments));
	const encodePayload = Schema.encodeEffect(Schema.Struct(event.payload));
	return {
		name: event.name,
		reads: event.reads,
		descriptor: {
			name: event.name,
			title: event.title,
			description: event.description,
			delivery: ['poll'],
			inputSchema: Tool.getJsonSchemaFromSchema(Schema.Struct({ ...event.arguments, ...Intent })),
			payloadSchema: Tool.getJsonSchemaFromSchema(Schema.Struct({ ...event.payload, ...Intent }))
		},
		poll: (functions, args, window) =>
			Effect.gen(function* () {
				const intent = yield* decodeIntent(args).pipe(Effect.mapError(invalidArguments));
				const decoded = yield* decodeArguments(args).pipe(Effect.mapError(invalidArguments));
				if (window === undefined) return { events: [], next: null };
				const page = yield* event.poll(functions, decoded, window);
				const events = yield* Effect.forEach(page.events, (occurrence) =>
					encodePayload(occurrence.data).pipe(
						Effect.orDie,
						Effect.map((data) => ({ ...occurrence, data: { ...data, ...intent } }))
					)
				);
				return { events, next: page.next };
			})
	};
};

const RequestId = Schema.Union([Schema.String, Schema.Finite]);

const EventsRequest = Schema.fromJsonString(
	Schema.Struct({
		id: RequestId,
		method: Schema.Literals(['events/list', 'events/poll', 'events/stream', 'events/subscribe']),
		params: Schema.Record(Schema.String, Schema.Unknown)
	})
);

const SERVER_META = {
	'io.modelcontextprotocol/serverInfo': { name: MCP_SERVER.name, version: MCP_SERVER.version }
};

const decodeRequest = Schema.decodeUnknownOption(EventsRequest);

const PollParams = Schema.Struct({
	arguments: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
	cursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
	maxAgeMs: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
	maxEvents: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)))
});
const decodePollParams = Schema.decodeUnknownEffect(PollParams);

const Cursor = Schema.fromJsonString(EventPosition);
const decodeCursor = Schema.decodeUnknownOption(Cursor);
const encodeCursor = Schema.encodeSync(Cursor);

class EventsError extends Data.TaggedError('EventsError')<{
	readonly code: number;
	readonly message: string;
	readonly data?: Readonly<Record<string, unknown>>;
	readonly status?: number;
}> {}

const invalidParams = (message: string) =>
	new EventsError({ code: McpSchema.INVALID_PARAMS_ERROR_CODE, message });

const forbidden = () => new EventsError({ code: -32024, message: 'Forbidden' });

const deliveryModes = { 'events/stream': 'push', 'events/subscribe': 'webhook' } as const;

const byteLength = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;

const poll = (functions: Functions, event: McpEvent, params: unknown) =>
	Effect.gen(function* () {
		const request = yield* decodePollParams(params).pipe(
			Effect.mapError((error) => invalidParams(error.message))
		);
		const now = yield* Clock.currentTimeMillis;
		const cursor = request.cursor ?? null;
		const stored = cursor === null ? Option.none() : decodeCursor(cursor);
		const before = now - Duration.toMillis(SETTLE_TIME);
		const maxReplay = Duration.toMillis(MAX_REPLAY);
		const floor = before - Math.min(request.maxAgeMs ?? maxReplay, maxReplay);
		const resumed = Option.filter(stored, ({ at }) => at >= floor);
		const after = Option.getOrElse(resumed, (): EventPosition => ({
			at: Option.isSome(stored) ? floor : now
		}));
		const page = yield* event
			.poll(
				functions,
				request.arguments ?? {},
				after.at < before
					? { after, before, limit: Math.min(request.maxEvents ?? MAX_EVENTS, MAX_EVENTS) }
					: undefined
			)
			.pipe(
				Effect.catchTags({
					InvalidArguments: (error) => Effect.fail(invalidParams(error.message)),
					Unauthenticated: () => Effect.fail(forbidden())
				})
			);

		const events = [];
		let next = page.next;
		let bytes = 0;
		let reached = after;
		for (const { position, eventId, data } of page.events) {
			const occurrence = {
				eventId,
				name: event.name,
				timestamp: new Date(position.at).toISOString(),
				data
			};
			bytes += byteLength(occurrence);
			if (events.length > 0 && bytes > MAX_ANSWER_BYTES) {
				next = reached;
				break;
			}
			events.push(occurrence);
			reached = position;
		}
		return {
			events,
			cursor: encodeCursor(next ?? (after.at < before ? { at: before } : after)),
			truncated: cursor !== null && Option.isNone(resumed),
			hasMore: next !== null,
			nextPollMs: Duration.toMillis(POLL_INTERVAL)
		};
	});

const answer = (
	functions: Functions,
	events: readonly McpEvent[],
	request: HttpServerRequest.HttpServerRequest,
	{ method, params }: (typeof EventsRequest)['Type']
) =>
	Effect.gen(function* () {
		const access = yield* McpAccess;
		const allowed = (event: McpEvent) => access.decide(event.reads)._tag === 'Allowed';
		if (method === 'events/list') {
			if (params.cursor !== undefined) return yield* invalidParams('Unknown cursor');
			return { events: events.filter(allowed).map(({ descriptor }) => descriptor) };
		}
		const header = request.headers['mcp-name'];
		if (header === undefined || McpServer.decodeNameHeader(header) !== params.name) {
			return yield* new EventsError({
				code: McpSchema.HEADER_MISMATCH_ERROR_CODE,
				message: 'Mcp-Name header does not match request parameters',
				status: 400
			});
		}
		const event = events.find(({ name }) => name === params.name);
		if (event === undefined) {
			return yield* new EventsError({
				code: -32023,
				message: 'NotFound',
				data: { kind: 'event' }
			});
		}
		if (!allowed(event)) return yield* forbidden();
		if (method !== 'events/poll') {
			return yield* new EventsError({
				code: -32026,
				message: 'Unsupported',
				data: { feature: 'deliveryMode', value: deliveryModes[method] }
			});
		}
		return yield* poll(functions, event, params);
	});

/**
 * Answers a request of the Events extension that the MCP layer admitted but has no method for. The
 * layer has then checked the media types, the protocol version, the metadata and `Mcp-Method`.
 */
export const answerEvents = (
	functions: Functions,
	events: readonly McpEvent[],
	request: HttpServerRequest.HttpServerRequest,
	body: string,
	refused: HttpServerResponse.HttpServerResponse
) =>
	Option.match(decodeRequest(body), {
		onNone: () => Effect.succeed(refused),
		onSome: (rpc) =>
			answer(functions, events, request, rpc).pipe(
				Effect.catchDefect((defect) =>
					Effect.logError(`mcp ${rpc.method} failed`, defect).pipe(
						Effect.andThen(
							new EventsError({ code: McpSchema.INTERNAL_ERROR_CODE, message: 'Internal error' })
						)
					)
				),
				Effect.match({
					onFailure: ({ code, message, data, status = 200 }) =>
						HttpServerResponse.jsonUnsafe(
							{ jsonrpc: '2.0', id: rpc.id, error: { code, message, data } },
							{ status }
						),
					onSuccess: (result) =>
						HttpServerResponse.jsonUnsafe({
							jsonrpc: '2.0',
							id: rpc.id,
							result: { resultType: 'complete', ...result, _meta: SERVER_META }
						})
				})
			)
	});
