import { describe, expect, it } from 'vitest';
import { crons, routes, tables } from './inventory-parsers.ts';

describe('the backend inventory parsers', () => {
	it('lists each table and then its indexes of every kind', () => {
		const schema = JSON.stringify({
			tables: [
				{
					tableName: 'users',
					indexes: [{ indexDescriptor: 'by_email' }],
					searchIndexes: [{ indexDescriptor: 'search_name' }]
				},
				{ tableName: 'logs' }
			]
		});
		expect(tables(schema)).toEqual(['users', 'users by_email', 'users search_name', 'logs']);
		expect(() => tables('{}')).toThrow('convex/schema.ts exports no table list');
	});

	it('names each cron job with its function', () => {
		expect(crons({ crons: { daily: { name: 'internal.jobs.run' }, raw: 'x' } })).toEqual([
			'daily internal.jobs.run',
			'raw x'
		]);
		expect(() => crons({})).toThrow('convex/crons.ts default-exports no cron jobs');
	});

	it('names each route by method and path', () => {
		expect(routes([['/api/auth', 'POST'], 'plain'])).toEqual(['POST /api/auth', 'plain']);
		expect(() => routes(undefined)).toThrow('convex/http.ts lists no routes');
	});
});
