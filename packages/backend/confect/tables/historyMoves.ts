import { Table } from '@confect/core';
import * as Schema from 'effect/Schema';

export default Table.make(() =>
	Schema.Struct({ fromId: Schema.String, toId: Schema.String })
).index('by_fromId', ['fromId']);
