import { Table } from '@confect/core';
import * as Schema from 'effect/Schema';
import { TourId, TourOutcome } from '../schemas/productTours';

export default Table.make(() =>
	Schema.Struct({
		userId: Schema.String,
		tourId: TourId,
		outcome: Schema.optional(TourOutcome),
		step: Schema.optional(Schema.String)
	})
).index('by_userId_and_tourId', ['userId', 'tourId']);
