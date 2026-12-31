// @vitest-environment node
/// <reference types="vite/client" />
import { MutationRunner, QueryRunner } from '@confect/server';
import { convexTest } from 'convex-test';
import { getFunctionName, type FunctionReference } from 'convex/server';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import * as HttpRouter from 'effect/http/HttpRouter';
import * as HttpServer from 'effect/http/HttpServer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { components, internal } from '../../convex/_generated/api';
import convexSchema from '../../convex/schema';
import authSchema from '../../convex-components/betterAuth/schema';
import refs from '../_generated/refs';
import { convexModules, preloadModules } from '../convexTest.modules';
import { McpAccess, type AccessDecision } from './access';
import { mcpRoutes, type McpRoutesOptions } from './endpoint';
import { defineEvent, MAX_ANSWER_BYTES, MAX_EVENTS, POLL_INTERVAL } from './events';
import { ListCommunityMessages } from './tools/community';

const betterAuthModules = await preloadModules(
	import.meta.glob('../../convex-components/betterAuth/**/*.ts')
);

const MCP_URL = 'https://deployment.example.test/mcp';
const REVISION = '2026-07-28';
const EVENT = 'community_message.posted';
const START = Date.UTC(2026, 0, 1);
const SECOND = 1_000;

const Occurrence = Schema.Struct({
	eventId: Schema.String,
	name: Schema.String,
	timestamp: Schema.String,
	data: Schema.Record(Schema.String, Schema.Unknown)
});
const Polled = Schema.Struct({
	result: Schema.Struct({
		resultType: Schema.Literal('complete'),
		events: Schema.Array(Occurrence),
		cursor: Schema.String,
		truncated: Schema.Boolean,
		hasMore: Schema.Boolean,
		nextPollMs: Schema.Number
	})
});
const decodePolled = Schema.decodeUnknownSync(Polled);

type Options = McpRoutesOptions & {
	readonly scopes?: readonly string[];
	readonly revoked?: boolean;
	readonly published?: () => Promise<unknown>;
};

const setup = async ({
	scopes = ['mcp:read'],
	revoked = false,
	published,
	...options
}: Options = {}) => {
	const t = convexTest(convexSchema, convexModules);
	t.registerComponent('betterAuth', authSchema, betterAuthModules);
	const user: { _id: string } = await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'user',
			data: {
				name: 'Ada',
				email: 'ada@example.test',
				emailVerified: true,
				role: 'user',
				createdAt: START,
				updatedAt: START
			}
		}
	});
	const reads: string[] = [];
	const runQuery = vi.fn();
	runQuery.mockImplementation(
		(reference: FunctionReference<'query', 'internal'>, args: Record<string, unknown>) => {
			const name = getFunctionName(reference);
			if (name !== 'oauth/access:verify') {
				reads.push(name);
				return published?.() ?? t.query(reference, args);
			}
			return Promise.resolve(
				revoked
					? null
					: {
							userId: user._id,
							scopes,
							clientId: 'client-1',
							expiresAt: Date.now() + 3_600_000,
							grant: '0',
							audience: MCP_URL,
							useRecordedAt: Date.now()
						}
			);
		}
	);
	const context = Layer.mergeAll(QueryRunner.layer(runQuery), MutationRunner.layer(vi.fn())).pipe(
		Layer.build,
		Effect.scoped,
		Effect.runSync
	);
	const { handler } = HttpRouter.toWebHandler(
		mcpRoutes(refs, options).pipe(Layer.provide(HttpServer.layerServices)),
		{ disableLogger: true }
	);
	const send = async (
		method: string,
		params: Record<string, unknown> = {},
		headers: Record<string, string> = {}
	) => {
		const response = await handler(
			new Request(MCP_URL, {
				method: 'POST',
				headers: {
					authorization: 'Bearer token',
					'content-type': 'application/json',
					accept: 'application/json, text/event-stream',
					'mcp-protocol-version': REVISION,
					'mcp-method': method,
					...(typeof params.name === 'string' ? { 'mcp-name': params.name } : {}),
					...headers
				},
				body: JSON.stringify({
					jsonrpc: '2.0',
					id: 7,
					method,
					params: {
						...params,
						_meta: {
							'io.modelcontextprotocol/protocolVersion': REVISION,
							'io.modelcontextprotocol/clientCapabilities': {}
						}
					}
				})
			}),
			context
		);
		const text = await response.text();
		return {
			status: response.status,
			challenge: response.headers.get('www-authenticate'),
			body: text === '' ? null : JSON.parse(text)
		};
	};
	const poll = async (params: Record<string, unknown> = {}) =>
		decodePolled((await send('events/poll', { name: EVENT, ...params })).body).result;
	const drain = async (cursor: string, params: Record<string, unknown> = {}) => {
		const batches: string[][] = [];
		let page = await poll({ ...params, cursor });
		batches.push(page.events.map(({ eventId }) => eventId));
		while (page.hasMore) {
			const { cursor: reached } = page;
			page = await poll({ ...params, cursor: reached });
			expect(page.cursor).not.toBe(reached);
			batches.push(page.events.map(({ eventId }) => eventId));
		}
		return { batches, cursor: page.cursor };
	};
	const publish = (settledAt: number, body = 'hello') =>
		t.run((ctx) =>
			ctx.db.insert('messages', { userId: user._id, body, quotaSettledAt: settledAt })
		);
	return { t, userId: user._id, reads, send, poll, drain, publish };
};

const at = (seconds: number) => vi.setSystemTime(START + seconds * SECOND);

const refuseAll = Layer.succeed(
	McpAccess,
	McpAccess.of({ decide: (): AccessDecision => ({ _tag: 'Refused' }) })
);

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'], now: START });
	vi.stubEnv('SITE_URL', 'https://app.example.test');
	vi.stubEnv('CONVEX_SITE_URL', 'https://deployment.example.test');
	vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret-test-secret-test-secret');
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.useRealTimers();
});

describe('discovery', () => {
	it('advertises the extension and lists the event type with its schemas', async () => {
		const { send } = await setup();
		const discovered = await send('server/discover');
		expect(discovered.body.result.capabilities.extensions).toEqual({
			'io.modelcontextprotocol/events': {}
		});
		const listed = await send('events/list');
		expect(listed.body).toEqual({
			jsonrpc: '2.0',
			id: 7,
			result: {
				resultType: 'complete',
				events: [
					expect.objectContaining({
						name: EVENT,
						delivery: ['poll'],
						inputSchema: expect.objectContaining({
							type: 'object',
							properties: { intent: expect.objectContaining({ type: 'string' }) }
						}),
						payloadSchema: expect.objectContaining({
							type: 'object',
							required: ['messageId', 'userId', 'preview']
						})
					})
				],
				_meta: discovered.body.result._meta
			}
		});
	});
});

describe('poll', () => {
	it('starts from now and returns a later message once, with the intent', async () => {
		const { userId, poll, publish } = await setup();
		await publish(START - SECOND, 'before the subscription');
		const first = await poll({ cursor: null });
		expect(first).toMatchObject({ events: [], truncated: false, hasMore: false });

		const messageId = await publish(START + SECOND, 'x'.repeat(1_000));
		at(60);
		const args = { intent: 'Greet newcomers' };
		const second = await poll({ cursor: first.cursor, arguments: args });
		expect(second).toMatchObject({ truncated: false, hasMore: false });
		expect(second.events).toEqual([
			{
				eventId: messageId,
				name: EVENT,
				timestamp: new Date(START + SECOND).toISOString(),
				data: { messageId, userId, preview: 'x'.repeat(200), intent: 'Greet newcomers' }
			}
		]);
		expect((await poll({ cursor: second.cursor, arguments: args })).events).toEqual([]);
	});

	it('returns messages of one millisecond once each across small pages', async () => {
		const { poll, drain, publish } = await setup();
		const { cursor } = await poll();
		const ids = [];
		for (let index = 0; index < 5; index += 1) ids.push(await publish(START + SECOND));
		at(60);
		const { batches } = await drain(cursor, { maxEvents: 2 });
		expect(batches).toEqual([ids.slice(0, 2), ids.slice(2, 4), ids.slice(4)]);
	});

	it('resumes after a message that was deleted since', async () => {
		const { t, poll, publish } = await setup();
		const { cursor } = await poll();
		const first = await publish(START + SECOND);
		const second = await publish(START + SECOND);
		at(60);
		const page = await poll({ cursor, maxEvents: 1 });
		await t.run((ctx) => ctx.db.delete('messages', first));
		const rest = await poll({ cursor: page.cursor });
		expect(rest.events.map(({ eventId }) => eventId)).toEqual([second]);
	});

	it('holds a message back until every older stamp has committed', async () => {
		const { poll, drain, publish } = await setup();
		const { cursor } = await poll();
		const early = await publish(START + 12 * SECOND);
		at(30);
		const pending = await poll({ cursor });
		expect(pending.events).toEqual([]);
		const late = await publish(START + 10 * SECOND);
		at(60);
		expect((await drain(pending.cursor)).batches).toEqual([[late, early]]);
	});

	it('returns a message whose quota check ended after that of a newer message', async () => {
		const { t, userId, poll, drain } = await setup();
		const { cursor } = await poll();
		const send = (body: string) =>
			t.run((ctx) => ctx.db.insert('messages', { userId, body, quotaPending: true }));
		const settle = (messageId: Awaited<ReturnType<typeof send>>) =>
			t.mutation(internal.messages.markMessageSettled, { messageId });
		at(1);
		const slow = await send('slow');
		at(2);
		const fast = await send('fast');
		await settle(fast);
		at(60);
		const first = await drain(cursor);
		expect(first.batches).toEqual([[fast]]);
		await settle(slow);
		at(120);
		expect((await drain(first.cursor)).batches).toEqual([[slow]]);
	});

	it('skips what is older than maxAgeMs and says so', async () => {
		const { poll, publish } = await setup();
		const { cursor } = await poll();
		await publish(START + 10 * SECOND);
		const recent = await publish(START + 90 * SECOND);
		at(120);
		const bounded = await poll({ cursor, maxAgeMs: 40 * SECOND });
		expect(bounded.events.map(({ eventId }) => eventId)).toEqual([recent]);
		expect(bounded.truncated).toBe(true);
		const wide = await poll({ cursor, maxAgeMs: 120 * SECOND });
		expect(wide.events).toHaveLength(2);
		expect(wide.truncated).toBe(false);
		expect(await poll({ cursor: null, maxAgeMs: 0 })).toMatchObject({
			events: [],
			truncated: false
		});
	});

	it('returns every message to a client that always sends a maxAgeMs of one interval', async () => {
		const { poll, publish } = await setup();
		const interval = Duration.toSeconds(POLL_INTERVAL);
		let { cursor } = await poll();
		const published: string[] = [];
		const received: string[] = [];
		for (let second = 1; second <= 8 * interval; second += 1) {
			at(second);
			if (second <= 5 * interval) published.push(await publish(START + second * SECOND));
			if (second % interval !== 0) continue;
			const page = await poll({ cursor, maxAgeMs: interval * SECOND });
			received.push(...page.events.map(({ eventId }) => eventId));
			cursor = page.cursor;
		}
		expect(received).toEqual(published);
	});

	it('replays no message older than a day, whatever the cursor says', async () => {
		const { poll, publish } = await setup();
		const day = 24 * 60 * 60;
		await publish(START - 2 * day * SECOND);
		const recent = await publish(START - day * SECOND + 60 * SECOND);
		const page = await poll({ cursor: JSON.stringify({ at: 0 }) });
		expect(page.events.map(({ eventId }) => eventId)).toEqual([recent]);
		expect(page.truncated).toBe(true);
	});

	it('reaches a match behind pages without one', async () => {
		const rows = Array.from({ length: 2 * MAX_EVENTS + 1 }, (_, index) => index);
		const match = rows.at(-1);
		const filtered = defineEvent({
			name: 'filtered.event',
			title: 'Filtered',
			description: 'Filtered',
			reads: ListCommunityMessages,
			arguments: { row: Schema.Finite },
			payload: { row: Schema.Finite },
			poll: (_functions, args, { after, limit }) => {
				const rest = rows.filter((row) => after.row === undefined || row > Number(after.row[0]));
				const read = rest.slice(0, limit);
				const last = read.at(-1);
				return Effect.succeed({
					events: read
						.filter((row) => row === args.row)
						.map((row) => ({
							position: { at: START, row: [row] },
							eventId: String(row),
							data: { row }
						})),
					next:
						last === undefined || read.length === rest.length ? null : { at: START, row: [last] }
				});
			}
		});
		const { poll, drain } = await setup({ events: [filtered] });
		const params = { name: 'filtered.event', arguments: { row: match } };
		const { cursor } = await poll(params);
		at(60);
		expect((await drain(cursor, params)).batches).toEqual([[], [], [String(match)]]);
	});

	it('restarts from now with truncated for a cursor it cannot read', async () => {
		const { poll, publish } = await setup();
		await publish(START - 60 * SECOND);
		const page = await poll({ cursor: 'not a cursor' });
		expect(page).toMatchObject({ events: [], truncated: true });
		expect(await poll({ cursor: page.cursor })).toMatchObject({ truncated: false });
	});

	it('bounds the answer by bytes and returns the rest in later pages', async () => {
		const blob = 'ü'.repeat(MAX_ANSWER_BYTES / 8);
		const rows = Array.from({ length: 9 }, (_, index) => index);
		const large = defineEvent({
			name: 'large.event',
			title: 'Large',
			description: 'Large',
			reads: ListCommunityMessages,
			arguments: {},
			payload: { blob: Schema.String },
			poll: (_functions, _args, { after }) =>
				Effect.succeed({
					events: rows
						.filter((row) => after.row === undefined || row > Number(after.row[0]))
						.map((row) => ({
							position: { at: START, row: [row] },
							eventId: String(row),
							data: { blob }
						})),
					next: null
				})
		});
		const { send, poll, drain } = await setup({ events: [large] });
		const { cursor } = await poll({ name: 'large.event' });
		at(60);
		const { batches } = await drain(cursor, { name: 'large.event' });
		expect(batches.flat()).toEqual(rows.map(String));
		expect(batches.map((batch) => batch.length)).toEqual([3, 3, 3]);
		const page = await send('events/poll', { name: 'large.event', cursor });
		expect(JSON.stringify(page.body.result.events).length).toBeLessThan(MAX_ANSWER_BYTES);
	});
});

describe('errors', () => {
	it.each([
		['an unknown event', 'events/poll', { name: 'nothing' }, -32023, { kind: 'event' }],
		[
			'push delivery',
			'events/stream',
			{ name: EVENT },
			-32026,
			{ feature: 'deliveryMode', value: 'push' }
		],
		[
			'webhook delivery',
			'events/subscribe',
			{ name: EVENT },
			-32026,
			{ feature: 'deliveryMode', value: 'webhook' }
		],
		[
			'wrong arguments',
			'events/poll',
			{ name: EVENT, arguments: { intent: 1 } },
			-32602,
			undefined
		],
		['maxEvents of 0', 'events/poll', { name: EVENT, maxEvents: 0 }, -32602, undefined],
		['a negative maxAgeMs', 'events/poll', { name: EVENT, maxAgeMs: -1 }, -32602, undefined],
		['a method it lacks', 'events/other', { name: EVENT }, -32601, undefined]
	])('answers %s with its code', async (_label, method, params, code, data) => {
		const { send, reads } = await setup();
		const { body } = await send(method, params);
		expect(body).toMatchObject({ jsonrpc: '2.0', id: 7, error: { code } });
		expect(body.error.data).toEqual(data);
		expect(reads).toEqual([]);
	});

	it.each([
		['another name header', { 'mcp-name': 'other' }, -32020],
		['another revision header', { 'mcp-protocol-version': '2025-11-25' }, -32020]
	])('refuses %s with HTTP 400', async (_label, headers, code) => {
		const { send, reads } = await setup();
		const answered = await send('events/poll', { name: EVENT }, headers);
		expect(answered).toMatchObject({ status: 400, body: { error: { code } } });
		expect(reads).toEqual([]);
	});

	it('hides the cause of an internal failure', async () => {
		const { send } = await setup({
			published: () => Promise.reject(new Error('detail 135790'))
		});
		const { body } = await send('events/poll', {
			name: EVENT,
			cursor: JSON.stringify({ at: START - 60_000 })
		});
		expect(body.error).toEqual({ code: -32603, message: 'Internal error' });
	});
});

describe('access', () => {
	const cursor = JSON.stringify({ at: START - 60_000 });

	it('challenges a poll beyond the scopes like a tool call and lists nothing', async () => {
		const { send, reads } = await setup({ scopes: [] });
		const polled = await send('events/poll', { name: EVENT, cursor });
		expect(polled.status).toBe(403);
		expect(polled.challenge).toContain('error="insufficient_scope", scope="mcp:read"');
		expect((await send('events/list')).body.result.events).toEqual([]);
		expect(reads).toEqual([]);
	});

	it('refuses a poll beyond the scopes with a Base64 name header', async () => {
		const { send, reads } = await setup({ scopes: [] });
		const encoded = `=?base64?${Buffer.from(EVENT).toString('base64')}?=`;
		const { body } = await send('events/poll', { name: EVENT, cursor }, { 'mcp-name': encoded });
		expect(body.error).toEqual({ code: -32024, message: 'Forbidden' });
		expect(reads).toEqual([]);
	});

	it('follows an access rule that refuses the tool that reads the messages', async () => {
		const { send, reads } = await setup({ access: refuseAll });
		const { body } = await send('events/poll', { name: EVENT, cursor });
		expect(body.error).toEqual({ code: -32024, message: 'Forbidden' });
		expect((await send('events/list')).body.result.events).toEqual([]);
		expect(reads).toEqual([]);
	});

	it('answers a revoked connection with 401', async () => {
		const { send, reads } = await setup({ revoked: true });
		const { status, body } = await send('events/poll', { name: EVENT, cursor });
		expect({ status, body, reads }).toEqual({ status: 401, body: null, reads: [] });
	});

	it('refuses a banned account in the query itself', async () => {
		const { t, userId, send, publish } = await setup();
		await publish(START - 50 * SECOND);
		await t.mutation(components.betterAuth.adapter.updateOne, {
			input: {
				model: 'user',
				where: [{ field: '_id', value: userId }],
				update: { banned: true }
			}
		});
		const { body } = await send('events/poll', { name: EVENT, cursor });
		expect(body.error).toEqual({ code: -32024, message: 'Forbidden' });
	});
});
