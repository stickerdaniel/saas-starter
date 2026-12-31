import { Table } from '@confect/core';
import * as Schema from 'effect/Schema';
import { MessageFields } from '../schemas/messages';

export default Table.make(() =>
	Schema.Struct({
		...MessageFields,
		quotaSettledAt: Schema.optional(Schema.Number),
		quotaPending: Schema.optional(Schema.Literal(true))
	})
)
	.index('by_user', ['userId'])
	.index('by_user_and_settled', ['userId', 'quotaSettledAt'])
	.index('by_quotaPending', ['quotaPending'])
	.index('by_quotaSettledAt', ['quotaSettledAt'])
	.index('by_userId_and_quotaPending', ['userId', 'quotaPending']);
