import { Table } from '@confect/core';
import * as Schema from 'effect/Schema';

export default Table.make(() =>
	Schema.Struct({
		userId: Schema.String,
		usageCounted: Schema.Boolean,
		turn: Schema.optional(
			Schema.Struct({ threadId: Schema.String, promptMessageId: Schema.String })
		)
	})
).index('by_thread', ['turn.threadId']);
