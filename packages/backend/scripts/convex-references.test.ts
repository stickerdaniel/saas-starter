import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { confectCodegen } from './confect-codegen';
import {
	argumentKeysIn,
	backendPaths,
	backendReferencesIn,
	brokenArguments,
	brokenReferences,
	consumerReferencesIn,
	expandNamespaceReferences,
	entryModules,
	identifiersIn,
	namespaceReferencesIn,
	protectedIdentifiersOf,
	requiredReferences,
	scheduledIdentifiersIn,
	type Reference
} from './convex-references';
import { freshSurfaceOf, surfaceOf, type Surface } from './convex-surface';

const file = 'src/example.ts';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FLAT = backendPaths('src/lib/convex');

describe('Convex consumer references', () => {
	it('reads a direct public or internal function path', () => {
		expect(
			identifiersIn(
				'client.query(api.users.viewer, {}); ctx.runMutation(internal.jobs.run, {});',
				file
			)
		).toEqual([
			{ identifier: 'users:viewer', visibility: 'public', file },
			{ identifier: 'jobs:run', visibility: 'internal', file }
		]);
	});

	it('reads a namespace passed through an any adapter', () => {
		expect(namespaceReferencesIn('setup({ convexApi: (api as any).autumn });', file)).toEqual([
			{ prefix: 'autumn', visibility: 'public', file }
		]);
	});

	it('expands a direct function below an any cast', () => {
		const surface: Surface = new Map([
			['users:viewer', { kind: 'query', visibility: 'public' }],
			['users/viewer:child', { kind: 'query', visibility: 'public' }]
		]);
		const cast = namespaceReferencesIn('client.query((api as any).users.viewer, {});', file);
		expect(expandNamespaceReferences(cast, surface)).toEqual([
			{ identifier: 'users:viewer', visibility: 'public', file },
			{ identifier: 'users/viewer:child', visibility: 'public', file }
		]);
	});

	it('expands a namespace to every matching published function', () => {
		const surface: Surface = new Map([
			['autumn:check', { kind: 'action', visibility: 'public' }],
			['autumn:checkout', { kind: 'action', visibility: 'public' }],
			['autumn:privateTask', { kind: 'action', visibility: 'internal' }],
			['users:viewer', { kind: 'query', visibility: 'public' }]
		]);
		expect(
			expandNamespaceReferences([{ prefix: 'autumn', visibility: 'public', file }], surface)
		).toEqual([
			{ identifier: 'autumn:check', visibility: 'public', file },
			{ identifier: 'autumn:checkout', visibility: 'public', file }
		]);
	});

	it('reads persisted runAfter and runAt targets', () => {
		const source = `
			import { api, internal } from './_generated/api';
			async function schedule(ctx) {
				await ctx.scheduler.runAfter(
					60_000,
					internal.emails.send.welcome,
					{}
				);
				await (ctx.scheduler).runAt(at, api.jobs.finish, {});
			}
		`;
		expect(scheduledIdentifiersIn(source, 'src/lib/convex/jobs.ts', FLAT).references).toEqual([
			{
				identifier: 'emails/send:welcome',
				visibility: 'internal',
				file: 'src/lib/convex/jobs.ts'
			},
			{
				identifier: 'jobs:finish',
				visibility: 'public',
				file: 'src/lib/convex/jobs.ts'
			}
		]);
	});

	it('reads a static makeFunctionReference scheduler target', () => {
		const source = `
			const insertUsage = makeFunctionReference<'mutation'>('usage/record:insert');
			async function schedule(ctx) {
				await ctx.scheduler.runAfter(0, insertUsage, {});
			}
		`;
		expect(
			scheduledIdentifiersIn(source, 'src/lib/convex/usage/record.ts', FLAT).references
		).toEqual([
			{
				identifier: 'usage/record:insert',
				visibility: 'public',
				file: 'src/lib/convex/usage/record.ts'
			},
			{
				identifier: 'usage/record:insert',
				visibility: 'internal',
				file: 'src/lib/convex/usage/record.ts'
			}
		]);
	});

	it('records a top-level var and let makeFunctionReference target', () => {
		const source = `
			var first = makeFunctionReference<'mutation'>('jobs:first');
			let second = makeFunctionReference<'mutation'>('jobs:second');
			async function schedule(ctx) {
				await ctx.scheduler.runAfter(0, first, {});
				await ctx.scheduler.runAt(at, second, {});
			}
		`;
		expect(scheduledIdentifiersIn(source, 'src/lib/convex/jobs.ts', FLAT).references).toEqual([
			{ identifier: 'jobs:first', visibility: 'public', file: 'src/lib/convex/jobs.ts' },
			{ identifier: 'jobs:first', visibility: 'internal', file: 'src/lib/convex/jobs.ts' },
			{ identifier: 'jobs:second', visibility: 'public', file: 'src/lib/convex/jobs.ts' },
			{ identifier: 'jobs:second', visibility: 'internal', file: 'src/lib/convex/jobs.ts' }
		]);
	});

	it('binds a shadowed target to its own declaration', () => {
		const source = `
			const target = makeFunctionReference<'mutation'>('jobs:old');
			async function schedule(ctx) {
				const target = makeFunctionReference<'mutation'>('jobs:new');
				await ctx.scheduler.runAfter(0, target, {});
			}
		`;
		expect(scheduledIdentifiersIn(source, 'src/lib/convex/jobs.ts', FLAT).references).toEqual([
			{ identifier: 'jobs:new', visibility: 'public', file: 'src/lib/convex/jobs.ts' },
			{ identifier: 'jobs:new', visibility: 'internal', file: 'src/lib/convex/jobs.ts' }
		]);
	});

	it('keeps a target shadowed only inside a sibling block', () => {
		const source = `
			const target = makeFunctionReference<'mutation'>('jobs:old');
			async function schedule(ctx) {
				await ctx.scheduler.runAfter(0, target, {});
				if (true) {
					const target = makeFunctionReference<'mutation'>('jobs:new');
				}
			}
		`;
		expect(scheduledIdentifiersIn(source, 'src/lib/convex/jobs.ts', FLAT).references).toEqual([
			{ identifier: 'jobs:old', visibility: 'public', file: 'src/lib/convex/jobs.ts' },
			{ identifier: 'jobs:old', visibility: 'internal', file: 'src/lib/convex/jobs.ts' }
		]);
	});

	it('does not preserve an atomic direct call inside Convex', () => {
		expect(
			scheduledIdentifiersIn(
				'await ctx.runMutation(internal.jobs.finish, {});',
				'src/lib/convex/jobs.ts',
				FLAT
			)
		).toEqual({ references: [], unresolved: [], unverifiedApiImports: [] });
	});

	it('fails closed on an internal re-exported through a barrel', () => {
		const file = 'src/lib/convex/jobs/queue.ts';
		const source = `
			import { internal } from './refs';
			export async function schedule(ctx) {
				await ctx.scheduler.runAfter(0, internal.jobs.deliver, {});
			}
		`;
		expect(consumerReferencesIn([{ file, source }], FLAT)).toMatchObject({
			references: [],
			chains: [{ prefix: 'jobs/deliver', visibility: 'internal', file }],
			unresolved: [{ file, expression: 'internal.jobs.deliver' }]
		});
	});

	it('keeps parameter and other imported targets out of the failing set', () => {
		const file = 'src/lib/convex/jobs/queue.ts';
		const source = `
			import { deliverLater } from './senders';
			export async function schedule(ctx, sender) {
				await ctx.scheduler.runAt(at, sender, {});
				await ctx.scheduler.runAfter(0, deliverLater, {});
			}
		`;
		expect(consumerReferencesIn([{ file, source }], FLAT).unresolved).toEqual([]);
	});
});

describe('function paths that backend source names', () => {
	const module = 'src/lib/convex/reports.ts';
	const SURFACE_ANY = path.join(ROOT, 'scripts/__fixtures__/convex-surface-any');
	const surfaceAnyModules = entryModules(
		[
			{ file: 'src/lib/convex/broken.ts', source: 'export const keep = 1;' },
			{ file: 'src/lib/convex/broken/adapted/schema.ts', source: 'export default 1;' },
			{ file: 'src/lib/convex/broken/adapted/helper.test.ts', source: 'export {};' },
			{ file: 'src/lib/convex/broken/adapted/placeholder.ts', source: '// No migrations yet.' },
			{ file: 'src/lib/convex/aggregate/convex.config.ts', source: 'export default 1;' },
			{ file: 'src/lib/convex/aggregate/public.ts', source: 'export const read = 1;' },
			{ file: 'src/lib/convex/_generated/api.js', source: 'export const api = 1;' }
		],
		FLAT
	);
	const helper = 'src/lib/confect/mcp/endpoint.ts';
	const read = (source: string, file = module) => {
		const found = backendReferencesIn(source, file, FLAT);
		return {
			paths: [...new Set(found.chains.map(({ visibility, prefix }) => `${visibility} ${prefix}`))],
			unsupported: found.unsupported.map(({ form, expression }) => `${form}: ${expression}`)
		};
	};

	it('keeps a direct call from an inline or extracted action handler', () => {
		const source = `
			import { internal } from './_generated/api';
			import { internalAction } from './_generated/server';
			async function summarize(ctx) {
				return ctx.runQuery(internal.metrics.daily.read, {});
			}
			export const report = internalAction({ handler: summarize });
			export const refresh = internalAction({
				handler: async (ctx) => {
					await ctx.runMutation(internal.metrics.daily.store, {});
					await ctx.runAction(internal.metrics.export.upload, {});
				}
			});
		`;
		expect(read(source)).toEqual({
			paths: [
				'internal metrics/daily/read',
				'internal metrics/daily/store',
				'internal metrics/export/upload'
			],
			unsupported: []
		});
	});

	it('keeps the mutations a Better Auth callback calls from its HTTP action', () => {
		const source = `
			import { betterAuth } from 'better-auth';
			import { internal } from '../convex/_generated/api';
			const authFunctions = internal.auth;
			export const createAuth = (ctx) =>
				betterAuth({
					emailAndPassword: {
						sendResetPassword: async ({ user, url }) => {
							await ctx.scheduler.runAfter(0, internal.emails.send.sendResetPasswordEmail, { url });
						}
					},
					emailVerification: {
						sendVerificationEmail: async ({ user, url }) => {
							await ctx.runMutation(internal.emails.send.sendVerificationEmail, { url });
						}
					},
					triggers: authFunctions
				});
		`;
		expect(read(source, 'src/lib/confect/authServer.ts')).toEqual({
			paths: [
				'internal auth',
				'internal emails/send/sendResetPasswordEmail',
				'internal emails/send/sendVerificationEmail'
			],
			unsupported: []
		});
	});

	it('follows aliases, destructured run methods, wrappers and a namespace import', () => {
		const source = `
			import * as generated from './_generated/api';
			import { internal as fns } from './_generated/api';
			const metrics = fns.metrics;
			const { daily } = metrics;
			export async function handler(ctx) {
				const { runQuery } = ctx;
				const run = ctx.runMutation;
				await runQuery(daily.read, {});
				await run((fns.metrics.daily as any).store!, {});
				await ctx.runQuery(generated.api.users.viewer, {});
				await ctx.runQuery(makeFunctionReference('metrics/weekly:read'), {});
			}
		`;
		expect(read(source).paths).toEqual([
			'internal metrics',
			'internal metrics/daily/read',
			'internal metrics/daily/store',
			'public users/viewer',
			'public metrics/weekly/read',
			'internal metrics/weekly/read'
		]);
	});

	it('reads the path after a visibility segment of a refs object passed to a helper', () => {
		const router = `
			import refs from '../_generated/refs';
			mount(mcpRoutes(refs));
			mount(metadataRoutes(refs.internal.oauth.metadata.read));
		`;
		const routes = `
			export const mcpRoutes = (functions) =>
				Effect.gen(function* () {
					yield* runQuery(functions.internal.oauth.access.verify, {});
				});
		`;
		expect(read(router, 'src/lib/confect/http.ts')).toEqual({
			paths: ['internal oauth/metadata/read'],
			unsupported: []
		});
		expect(read(routes, helper)).toEqual({
			paths: ['internal oauth/access/verify'],
			unsupported: []
		});
	});

	it('ignores an api member of another library and type positions', () => {
		const source = `
			import { internal } from './_generated/api';
			type Verify = typeof internal.oauth.verify;
			export async function ban(auth, headers) {
				await call(auth.api, headers);
				return autumn.api().customers.get();
			}
		`;
		expect(read(source)).toEqual({ paths: [], unsupported: [] });
	});

	it('reports each form whose path it cannot read', () => {
		const source = `
			import { internal } from './_generated/api';
			import refs from '../confect/_generated/refs';
			export async function handler(ctx, name, { internal: given }) {
				await ctx.runMutation(internal.emails.send[name], {});
				await ctx.runQuery(refs[name].oauth.verify, {});
				let { emails } = internal;
				register(internal);
				register({ internal });
				register({ ...internal });
				register(refs.public);
			}
		`;
		expect(read(source).unsupported).toEqual([
			'destructuring: internal: given',
			'computed key: internal.emails.send[name]',
			'computed key: refs[name]',
			'namespace value: internal',
			'namespace value: internal',
			'namespace value: internal',
			'namespace value: internal',
			'namespace value: refs.public'
		]);
	});

	it('reads a visibility segment and a root spelled like the generated api as two candidates', () => {
		const source = `
			import * as generated from './_generated/api';
			const { internal: fns } = generated;
			export const verify = (ctx, api) => {
				ctx.runQuery(api.internal.oauth.access.verify, {});
				ctx.runQuery(fns.oauth.access.revoke, {});
			};
		`;
		expect(read(source)).toEqual({
			paths: [
				'internal oauth/access/verify',
				'public internal/oauth/access/verify',
				'internal oauth/access/revoke'
			],
			unsupported: []
		});
	});

	it('leaves component paths and primitive fields alone', () => {
		const source = `
			import { components } from './_generated/api';
			export const count = (ctx, key, row: { public: string | boolean }) => {
				ctx.runQuery(components.aggregate.public[key], {});
				const {
					aggregate: { [key]: picked }
				} = components;
				let ref;
				({ ['public']: ref } = components.aggregate);
				return row.public;
			};
		`;
		expect(read(source)).toEqual({ paths: [], unsupported: [] });
	});

	it('reports a visibility object it cannot follow and every destructured key it cannot read', () => {
		const source = `
			import { internal } from './_generated/api';
			import refs from '../confect/_generated/refs';
			export const verify = (ctx, functions, group, module, key, { 'internal': quoted }) => {
				const fns = functions.internal;
				ctx.runQuery(internal[group][module].verify, {});
				const { [key]: picked } = internal;
				let assigned;
				({ internal: assigned } = refs);
				({ ['internal']: assigned } = refs);
				({ [key]: assigned } = refs);
				const { ['internal']: bracketed } = functions;
			};
		`;
		expect(read(source).unsupported).toEqual([
			"destructuring: 'internal': quoted",
			'namespace value: functions.internal',
			'computed key: internal[group]',
			'destructuring: [key]: picked',
			'destructuring: internal: assigned',
			"destructuring: ['internal']: assigned",
			'destructuring: [key]: assigned',
			"destructuring: ['internal']: bracketed"
		]);
	});

	it('recovers a function a backend chain names behind an adapter assertion', () => {
		const consumers = consumerReferencesIn(
			[
				{
					file: module,
					source: "import { api } from './_generated/api'; ctx.runQuery(api.broken.adapted, {});"
				}
			],
			FLAT
		);
		expect(
			surfaceOf(SURFACE_ANY, protectedIdentifiersOf(consumers, surfaceAnyModules)).get(
				'broken:adapted'
			)
		).toEqual({ kind: 'query', visibility: 'public' });
	});

	it('names only the modules Convex deploys', () => {
		expect(surfaceAnyModules).toEqual(['broken']);
	});

	it('protects every export of an existing module a backend chain passes on', () => {
		const consumers = consumerReferencesIn(
			[{ file: module, source: "import { api } from './_generated/api'; register(api.broken);" }],
			FLAT
		);
		expect(() =>
			surfaceOf(SURFACE_ANY, protectedIdentifiersOf(consumers, surfaceAnyModules))
		).toThrow(/broken:erased/);
	});

	it('reports a computed key after a visibility segment of a passed object', () => {
		expect(
			read(
				'export const run = (functions, name) => runQuery(functions.internal[name].verify, {});',
				helper
			).unsupported
		).toEqual(['computed key: functions.internal[name]']);
	});
});

describe('scheduled targets under src/lib/confect', () => {
	const helper = 'src/lib/confect/support/delivery.ts';
	const deliver = {
		identifier: 'support/notifications:deliver',
		visibility: 'internal',
		file: helper
	} as const;
	const refresh = {
		identifier: 'users/profile:refresh',
		visibility: 'public',
		file: helper
	} as const;

	it('reads a ctx.scheduler target in a helper beside the functions directory', () => {
		const source = `
			import { internal } from '../../convex/_generated/api';
			export async function schedule(ctx) {
				await ctx.runMutation(internal.support.threads.touch, {});
				await ctx.scheduler.runAfter(0, internal.support.threads.sweepEmptyThread, {});
			}
		`;
		expect(consumerReferencesIn([{ file: helper, source }], FLAT)).toEqual({
			references: [
				{ identifier: 'support/threads:sweepEmptyThread', visibility: 'internal', file: helper }
			],
			namespaces: [],
			chains: [
				{ prefix: 'support/threads/touch', visibility: 'internal', file: helper },
				{ prefix: 'support/threads/sweepEmptyThread', visibility: 'internal', file: helper }
			],
			unresolved: [],
			unsupported: []
		});
	});

	it('resolves a Scheduler ref through the generated refs', () => {
		const source = `
			import * as Duration from 'effect/Duration';
			import * as Effect from 'effect/Effect';
			import refs from '../_generated/refs';
			import { Scheduler } from '../_generated/services';

			export const schedule = Effect.gen(function* () {
				const scheduler = yield* Scheduler;
				yield* scheduler.runAfter(Duration.minutes(5), refs.internal.support.notifications.deliver, {
					text: 'Hello'
				});
				yield* scheduler.runAt(at, refs.public.users.profile.refresh, {});
			});
		`;
		expect(consumerReferencesIn([{ file: helper, source }], FLAT)).toMatchObject({
			references: [deliver, refresh],
			unresolved: []
		});
	});

	it('follows an aliased and destructured refs import', () => {
		const source = `
			import confectRefs from '../_generated/refs';
			import { Scheduler } from '../_generated/services';

			const { internal: confectInternal } = confectRefs;
			const {
				public: { users }
			} = confectRefs;

			export const schedule = Effect.gen(function* () {
				const { runAfter, runAt } = yield* Scheduler;
				yield* runAfter(Duration.zero, confectInternal.support.notifications.deliver, {});
				yield* runAt(at, users.profile.refresh, {});
			});
		`;
		expect(consumerReferencesIn([{ file: helper, source }], FLAT).references).toEqual([
			deliver,
			refresh
		]);
	});

	it('follows a ref stored in a local const before the call', () => {
		const source = `
			import refs from '../_generated/refs';

			export const schedule = Effect.gen(function* () {
				const target = refs.internal.support.notifications.deliver;
				yield* (yield* Scheduler).runAfter(Duration.zero, target, {});
			});
		`;
		expect(consumerReferencesIn([{ file: helper, source }], FLAT).references).toEqual([deliver]);
	});

	it('resolves a locally declared internal through its initializer', () => {
		const source = `
			import refs from '../_generated/refs';

			const internal = refs.internal.real;
			export const schedule = Effect.gen(function* () {
				yield* (yield* Scheduler).runAfter(Duration.zero, internal.jobs.deliver, {});
			});
		`;
		expect(consumerReferencesIn([{ file: helper, source }], FLAT).references).toEqual([
			{ identifier: 'real/jobs:deliver', visibility: 'internal', file: helper }
		]);
	});

	it('does not resolve an internal imported from an unrelated module', () => {
		const source = `
			import { internal } from '../support/paths';

			export async function schedule(ctx) {
				await ctx.scheduler.runAfter(0, internal.jobs.deliver, {});
			}
		`;
		expect(consumerReferencesIn([{ file: helper, source }], FLAT)).toMatchObject({
			references: [],
			unresolved: [{ file: helper, expression: 'internal.jobs.deliver' }]
		});
	});

	it('does not resolve an internal from a lookalike generated api module', () => {
		const source = `
			import { internal } from '../alternate/_generated/api';

			export async function schedule(ctx) {
				await ctx.scheduler.runAfter(0, internal.jobs.deliver, {});
			}
		`;
		expect(consumerReferencesIn([{ file: helper, source }], FLAT)).toMatchObject({
			references: [],
			unresolved: [{ file: helper, expression: 'internal.jobs.deliver' }]
		});
	});

	it('reads a call whose method name is escaped', () => {
		const source = `
			import refs from '../_generated/refs';

			export const schedule = Effect.gen(function* () {
				yield* (yield* Scheduler)['run\\u0041fter'](Duration.zero, refs.internal.support.notifications.deliver, {});
			});
		`;
		expect(consumerReferencesIn([{ file: helper, source }], FLAT).references).toEqual([deliver]);
	});

	it('reads a call through a chain of scheduler aliases', () => {
		const source = `
			import refs from '../_generated/refs';

			export const schedule = Effect.gen(function* () {
				const scheduler = yield* Scheduler;
				const enqueue = scheduler.runAfter;
				const dispatch = enqueue;
				yield* dispatch(Duration.zero, refs.internal.support.notifications.deliver, {});
			});
		`;
		expect(consumerReferencesIn([{ file: helper, source }], FLAT).references).toEqual([deliver]);
	});

	it('reads calls through a renamed scheduler method', () => {
		const source = `
			import refs from '../_generated/refs';

			export const schedule = Effect.gen(function* () {
				const scheduler = yield* Scheduler;
				const enqueue = scheduler.runAfter;
				const { runAt: enqueueAt } = scheduler;
				yield* enqueue(Duration.zero, refs.internal.support.notifications.deliver, {});
				yield* enqueueAt(at, refs.public.users.profile.refresh, {});
			});
		`;
		expect(consumerReferencesIn([{ file: helper, source }], FLAT).references).toEqual([
			deliver,
			refresh
		]);
	});

	it('reports every target it cannot resolve with its file and line', () => {
		const source = [
			"import refs from '../other/refs';",
			'export const schedule = Effect.gen(function* () {',
			'	const scheduler = yield* Scheduler;',
			'	yield* scheduler.runAfter(Duration.zero, pick(kind), {});',
			'	yield* scheduler.runAfter(Duration.zero, refs.internal.support.notifications.deliver, {});',
			'});',
			'export async function admit(ctx, sender) {',
			'	await ctx.scheduler.runAt(at, sender, {});',
			'}'
		].join('\n');
		expect(consumerReferencesIn([{ file: helper, source }], FLAT)).toMatchObject({
			references: [],
			unresolved: [
				{ file: helper, line: 4, expression: 'pick(kind)' },
				{ file: helper, line: 5, expression: 'refs.internal.support.notifications.deliver' },
				{ file: helper, line: 8, expression: 'sender' }
			]
		});
	});

	it('leaves an unresolved target in the functions directory to the published surface', () => {
		const source =
			'export async function admit(ctx, sender) { await ctx.scheduler.runAt(at, sender, {}); }';
		expect(
			consumerReferencesIn([{ file: 'src/lib/convex/admission.ts', source }], FLAT).unresolved
		).toEqual([]);
	});
});

describe('argument keys of referenced functions', () => {
	const viewer: Reference = { identifier: 'users:viewer', visibility: 'public', file };
	const golden = (args: unknown, columns = ['visibility', 'args keys']) => ({
		columns,
		modules: { users: { viewer: ['public', args] } }
	});
	const verdict = (was: object, now: object, required = [viewer]) =>
		brokenArguments(required, argumentKeysIn(was), argumentKeysIn(now));

	it.each([
		['adds a required key', {}, { team: 'required' }, 'team', 'added-required'],
		['removes a required key', { name: 'required' }, {}, 'name', 'removed-required']
	])('breaks a call when the head %s', (_change, was, now, key, rule) => {
		expect(verdict(golden(was), golden(now))).toEqual([{ reference: viewer, key, rule }]);
	});

	it.each([
		['adds an optional key', {}, { team: 'optional' }],
		['requires an optional key', { team: 'optional' }, { team: 'required' }],
		['makes a required key optional', { name: 'required' }, { name: 'optional' }],
		['removes an optional key', { name: 'optional' }, {}]
	])('accepts a head that %s', (_change, was, now) => {
		expect(verdict(golden(was), golden(now))).toEqual([]);
	});

	it.each([
		['no key map', (keys: object) => [golden(null), golden(keys)]],
		['no key column', (keys: object) => [golden(keys, ['visibility', 'kind']), golden(keys)]],
		['no registrations', (keys: object) => [{}, golden(keys)]]
	])('gives no verdict on a side with %s', (_shape, sides) => {
		const [without, team] = sides({ team: 'required' });
		const [, name] = sides({ name: 'required' });

		expect(verdict(without!, team!)).toEqual([]);
		expect(verdict(name!, without!)).toEqual([]);
	});

	it('ignores a changed function that the baseline app does not reference', () => {
		const settings = { ...viewer, identifier: 'users:settings' };

		expect(verdict(golden({}), golden({ team: 'required' }), [settings])).toEqual([]);
	});
});

const GROUP_IMPL_IMPORTS = `import { FunctionImpl, GroupImpl } from '../_generated/server';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import notifications from './notifications.spec';
`;

function notificationsSpec(names: readonly string[]): string {
	const functions = names.map(
		(name) =>
			`\n\t.addFunction(\n\t\tFunctionSpec.internalMutation({ name: '${name}', args: () => ({ text: Schema.String }), returns: () => Schema.Null })\n\t)`
	);
	return `import { FunctionSpec, GroupSpec } from '@confect/core';
import * as Schema from 'effect/Schema';

export default GroupSpec.make()${functions.join('')};
`;
}

function notificationsImpl(names: readonly string[]): string {
	const layers = names.map(
		(name) =>
			`\tLayer.provide(FunctionImpl.make(notifications, '${name}', () => Effect.succeed(null))),`
	);
	return `${GROUP_IMPL_IMPORTS}
export default GroupImpl.make(notifications).pipe(
${layers.join('\n')}
	GroupImpl.finalize
);
`;
}

const CONFECT_FIXTURE: Record<string, string> = {
	'package.json': JSON.stringify({ name: 'fixture', private: true, type: 'module' }),
	'convex.json': JSON.stringify({ functions: 'src/lib/convex/' }),
	'src/lib/convex/convex.config.ts': `import { defineApp } from 'convex/server';

export default defineApp();
`,
	'src/lib/confect/tables/notes.ts': `import { Table } from '@confect/core';
import * as Schema from 'effect/Schema';

export default Table.make(() => Schema.Struct({ text: Schema.String }));
`,
	'src/lib/confect/support/delivery.ts': `import * as DateTime from 'effect/DateTime';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import refs from '../_generated/refs';
import { Scheduler } from '../_generated/services';

export const scheduleDelivery = Effect.gen(function* () {
	const scheduler = yield* Scheduler;
	yield* scheduler.runAfter(Duration.minutes(5), refs.internal.support.notifications.deliver, {
		text: 'Hello'
	});
});

export const scheduleReminders = Effect.gen(function* () {
	const scheduler = yield* Scheduler;
	const enqueue = scheduler.runAfter;
	yield* enqueue(Duration.hours(1), refs.internal.support.notifications.remind, { text: 'Hello' });
	const { runAt: enqueueAt } = yield* Scheduler;
	yield* enqueueAt(DateTime.makeUnsafe('2030-01-01T00:00:00Z'), refs.internal.support.notifications.escalate, {
		text: 'Hello'
	});
});
`,
	'src/lib/confect/support/retries.ts': `import { internal } from '../../convex/_generated/api';
import type { MutationCtx } from '../../convex/_generated/server';

export async function scheduleRetry(ctx: MutationCtx): Promise<void> {
	await ctx.scheduler.runAfter(0, internal.support.notifications.retry, { text: 'Hello' });
	await ctx.runMutation(internal.support.notifications.notify, { text: 'Hello' });
}
`
};

describe('Confect scheduled targets against the generated surface', () => {
	it('fails when the head removes a target src/lib/confect schedules or calls', async () => {
		const root = mkdtempSync(path.join(tmpdir(), 'convex-compat-confect-'));
		try {
			for (const [file, contents] of Object.entries(CONFECT_FIXTURE)) {
				mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
				writeFileSync(path.join(root, file), contents);
			}
			copyFileSync(
				path.join(ROOT, 'convex/tsconfig.json'),
				path.join(root, 'src/lib/convex/tsconfig.json')
			);
			symlinkSync(path.join(ROOT, 'node_modules'), path.join(root, 'node_modules'), 'junction');
			const consumers = consumerReferencesIn(
				['src/lib/confect/support/delivery.ts', 'src/lib/confect/support/retries.ts'].map(
					(file) => ({ file, source: readFileSync(path.join(root, file), 'utf8') })
				),
				FLAT
			);
			const surfaceWith = async (names: readonly string[]) => {
				writeFileSync(
					path.join(root, 'src/lib/confect/support/notifications.spec.ts'),
					notificationsSpec(names)
				);
				writeFileSync(
					path.join(root, 'src/lib/confect/support/notifications.impl.ts'),
					notificationsImpl(names)
				);
				await confectCodegen(root);
				return freshSurfaceOf(
					path.join(root, 'src/lib/convex'),
					protectedIdentifiersOf(consumers, [])
				);
			};

			const promised = await surfaceWith([
				'deliver',
				'remind',
				'escalate',
				'retry',
				'notify',
				'keep'
			]);
			const required = requiredReferences(consumers, promised);
			const available = await surfaceWith(['keep']);

			expect(brokenReferences(required, promised, promised)).toEqual([]);
			const broken = brokenReferences(required, promised, available);
			expect(new Set(broken.map(({ identifier, file }) => `${identifier} ${file}`))).toEqual(
				new Set([
					'support/notifications:deliver src/lib/confect/support/delivery.ts',
					'support/notifications:remind src/lib/confect/support/delivery.ts',
					'support/notifications:escalate src/lib/confect/support/delivery.ts',
					'support/notifications:retry src/lib/confect/support/retries.ts',
					'support/notifications:notify src/lib/confect/support/retries.ts'
				])
			);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	}, 120_000);
});
