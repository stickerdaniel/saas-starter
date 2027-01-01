import { createApi } from '@convex-dev/better-auth';
import schema from './schema';
import { tableRules } from './tableRules';

export const {
	create,
	findOne,
	findMany,
	updateOne,
	updateMany,
	deleteOne,
	deleteMany,
	consumeOne,
	incrementOne
} = createApi(schema, tableRules);
