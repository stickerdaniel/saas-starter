import * as Schema from 'effect/Schema';

/**
 * A place in an index that orders rows by event time. `at` is that time in milliseconds and `row`
 * the rest of the index key. With `row` the position lies directly after that row, without it
 * directly before the first row of the millisecond.
 */
export const EventPosition = Schema.Struct({
	at: Schema.Finite,
	row: Schema.optionalKey(Schema.Array(Schema.Union([Schema.String, Schema.Finite])))
});
export type EventPosition = typeof EventPosition.Type;
