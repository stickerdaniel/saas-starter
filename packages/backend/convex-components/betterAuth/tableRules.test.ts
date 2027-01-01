// @vitest-environment node
import { createApi } from '@convex-dev/better-auth';
import { convexTest } from 'convex-test';
import { describe, expect, it, vi } from 'vitest';
import { components } from '../../convex/_generated/api';
import appSchema from '../../convex/schema';
import * as adapter from './adapter';
import { convexModules } from '../../confect/convexTest.modules';
import authSchema, { tables } from './schema';

vi.stubEnv('SITE_URL', 'https://table-rules.test');
vi.stubEnv('BETTER_AUTH_SECRET', 'table-rules-component-test-secret');

const { createAuthOptions } = await import('../../confect/authServer');

function harness(api: object) {
	const t = convexTest({ schema: appSchema, modules: convexModules });
	t.registerComponent('betterAuth', authSchema, {
		'./_generated/api.ts': async () => ({}),
		'./adapter.ts': async () => api
	});
	return t;
}

type Table = keyof typeof tables;
type Value = string | number | boolean | string[];
type FieldValidator = { kind: string; isOptional: string };

let sequence = 0;
function fresh({ kind }: FieldValidator): Value {
	sequence += 1;
	if (kind === 'float64') return sequence;
	if (kind === 'boolean') return false;
	return kind === 'array' ? [`${sequence}`] : `value-${sequence}`;
}

const document = (table: Table, shared: Record<string, Value> = {}) => ({
	...Object.fromEntries(
		Object.entries(tables[table].validator.fields as Record<string, FieldValidator>)
			.filter(([, validator]) => validator.isOptional === 'required')
			.map(([field, validator]) => [field, fresh(validator)])
	),
	...shared
});

const fieldSets = (table: Table): string[][] => [
	...Object.keys(tables[table].validator.fields).map((field) => [field]),
	...tables[table][' indexes']()
		.map(({ fields }) => fields as string[])
		.filter((fields) => fields.length > 1)
];

function valueOf(table: Table, field: string): Value {
	const validator = (tables[table].validator.fields as Record<string, FieldValidator>)[field]!;
	return fresh(
		validator.kind === 'union'
			? (validator as FieldValidator & { members: FieldValidator[] }).members.find(
					({ kind }) => kind !== 'null'
				)!
			: validator
	);
}

async function outcome(run: () => Promise<unknown>) {
	try {
		await run();
		return 'accepted';
	} catch (error) {
		return String(error);
	}
}

async function repeats(api: object, table: Table) {
	sequence = 0;
	const t = harness(api);
	const insert = async (data: object) =>
		(await t.mutation(components.betterAuth.adapter.create, {
			input: { model: table, data } as never
		})) as { _id: string };
	const results: Record<string, { create: string; update: string }> = {};
	for (const fields of fieldSets(table)) {
		const shared = Object.fromEntries(fields.map((field) => [field, valueOf(table, field)]));
		await insert(document(table, shared));
		const other = await insert(document(table));
		results[fields.join(' + ')] = {
			create: await outcome(() => insert(document(table, shared))),
			update: await outcome(() =>
				t.mutation(components.betterAuth.adapter.updateOne, {
					input: {
						model: table,
						where: [{ field: '_id', value: other._id }],
						update: shared
					} as never
				})
			)
		};
	}
	return results;
}

describe('the component adapter refuses what the full Better Auth configuration refuses', () => {
	const configured = createApi(authSchema, createAuthOptions);

	it.each(Object.keys(tables) as Table[])('when a %s row repeats a value', async (table) => {
		expect(
			await repeats(adapter, table),
			'tableRules.ts names the unique fields and indexes that the plugins in createAuthOptions declare'
		).toEqual(await repeats(configured, table));
	});

	it('refuses a repeated email, session token, client id and client resource link', async () => {
		const refusals = async (table: Table, fields: string) =>
			(await repeats(adapter, table))[fields]?.create;
		expect(await refusals('user', 'email')).toContain('user email already exists');
		expect(await refusals('session', 'token')).toContain('session token already exists');
		expect(await refusals('oauthClient', 'clientId')).toContain('already exists');
		expect(await refusals('oauthClientResource', 'clientId + resourceId')).toContain('unique');
	});
});
