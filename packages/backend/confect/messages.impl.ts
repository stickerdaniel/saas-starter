import { FunctionImpl, GroupImpl } from './_generated/server';
import { getPage } from 'convex-helpers/server/pagination';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import { components } from '../convex/_generated/api';
import type { Id } from '../convex/_generated/dataModel';
import type { MutationCtx as ConvexMutationCtx } from '../convex/_generated/server';
import schema from '../convex/schema';
import refs from './_generated/refs';
import { MutationCtx, MutationRunner, QueryCtx, Scheduler } from './_generated/services';
import { ensureCaptureStart } from './admin/journey/capture';
import { checkAndCountUsage } from './autumn';
import { MAX_MESSAGE_LENGTH } from './constants';
import { requireBillingConfiguration } from './env';
import { CommunityRefusal } from './errorCodecs';
import RequireUserImpl, { actingUser } from './middleware/RequireUser.impl';
import { CurrentUser } from './middleware/RequireUser.spec';
import messages from './messages.spec';
import { appRateLimiter } from './rateLimit';
import { RateLimited } from '../shared/effect/errors';

const MessageAuthor = Schema.Struct({
	_id: Schema.String,
	name: Schema.optional(Schema.String),
	email: Schema.optional(Schema.String),
	image: Schema.optional(Schema.NullOr(Schema.String))
});

const authorOf = Schema.decodeUnknownOption(MessageAuthor);

const LISTED_MESSAGES = 100;

const listMessages = (viewerId: string) =>
	Effect.gen(function* () {
		const ctx = yield* QueryCtx;
		const [published, ownPending] = yield* Effect.promise(() =>
			Promise.all([
				ctx.db
					.query('messages')
					.withIndex('by_quotaPending', (q) => q.eq('quotaPending', undefined))
					.order('desc')
					.take(LISTED_MESSAGES),
				ctx.db
					.query('messages')
					.withIndex('by_userId_and_quotaPending', (q) =>
						q.eq('userId', viewerId).eq('quotaPending', true)
					)
					.order('desc')
					.take(LISTED_MESSAGES)
			])
		);
		const chronological = [...published, ...ownPending]
			.sort((a, b) => a._creationTime - b._creationTime || (a._id < b._id ? -1 : 1))
			.slice(-LISTED_MESSAGES);
		const authorIds = [...new Set(chronological.map((message) => message.userId))];
		const authors = new Map<string, { name: string; image?: string }>();
		if (authorIds.length > 0) {
			const result = yield* Effect.promise(() =>
				ctx.runQuery(components.betterAuth.adapter.findMany, {
					model: 'user',
					paginationOpts: { cursor: null, numItems: authorIds.length },
					where: [{ field: '_id', operator: 'in', value: authorIds }]
				})
			);
			for (const { _id, name, email, image } of result.page.flatMap((record: unknown) =>
				Option.toArray(authorOf(record))
			)) {
				authors.set(_id, { name: name ?? email ?? 'Anonymous', image: image ?? undefined });
			}
		}
		return chronological.map((message) => {
			const author = authors.get(message.userId);
			return {
				_id: message._id,
				_creationTime: message._creationTime,
				userId: message.userId,
				body: message.body,
				author: author?.name ?? 'Anonymous',
				authorImage: author?.image
			};
		});
	});

const sendMessage = (body: string) =>
	Effect.gen(function* () {
		if (body.length > MAX_MESSAGE_LENGTH) {
			return yield* Effect.fail(new CommunityRefusal({ maxLength: MAX_MESSAGE_LENGTH }));
		}
		yield* Effect.sync(requireBillingConfiguration);
		const { _id: userId } = yield* CurrentUser;
		const ctx = yield* MutationCtx;
		const status = yield* Effect.promise(() =>
			appRateLimiter.limit(ctx, 'communityMessage', { key: userId })
		);
		if (!status.ok) return yield* Effect.fail(new RateLimited({ retryAfter: status.retryAfter }));
		const messageId = yield* Effect.promise(() =>
			ctx.db.insert('messages', { body, userId, quotaPending: true })
		);
		yield* (yield* Scheduler).runAfter(
			Duration.zero,
			refs.internal.messages.enforceAndTrackMessageUsage,
			{ userId, messageId }
		);
		return { messageId };
	});

const unsettledMessageOfLiveAuthor = (ctx: ConvexMutationCtx, messageId: Id<'messages'>) =>
	Effect.promise(async () => {
		const message = await ctx.db.get('messages', messageId);
		if (!message || message.quotaSettledAt !== undefined) return null;
		const owner = await ctx.runQuery(components.betterAuth.adapter.findOne, {
			model: 'user',
			where: [{ field: '_id', operator: 'eq', value: message.userId }],
			select: ['_id']
		});
		return owner ? message : null;
	});

const settleMessage = (ctx: ConvexMutationCtx, messageId: Id<'messages'>) =>
	Effect.promise(async () => {
		await ctx.db.patch('messages', messageId, {
			quotaSettledAt: Date.now(),
			quotaPending: undefined
		});
		await ensureCaptureStart(ctx, 'community');
	});

export default GroupImpl.make(messages).pipe(
	Layer.provide([
		FunctionImpl.make(messages, 'admitOutageMessage', ({ messageId }) =>
			Effect.gen(function* () {
				const ctx = yield* MutationCtx;
				const message = yield* unsettledMessageOfLiveAuthor(ctx, messageId);
				if (!message) return null;
				const allowance = yield* Effect.promise(() =>
					appRateLimiter.limit(ctx, 'communityOutageAllowance', { key: message.userId })
				);
				if (allowance.ok) yield* settleMessage(ctx, messageId);
				else yield* Effect.promise(() => ctx.db.delete('messages', messageId));
				return null;
			})
		),
		FunctionImpl.make(messages, 'enforceAndTrackMessageUsage', ({ userId, messageId }) =>
			Effect.gen(function* () {
				const outcome = yield* Effect.promise(() =>
					checkAndCountUsage({ customerId: userId, featureId: 'messages' })
				);
				const mutations = yield* MutationRunner;
				yield* mutations
					.runMutation(
						outcome === 'counted'
							? refs.internal.messages.markMessageSettled
							: outcome === 'unavailable'
								? refs.internal.messages.admitOutageMessage
								: refs.internal.messages.removeMessage,
						{ messageId }
					)
					.pipe(Effect.catchTag('SchemaError', Effect.die));
				return null;
			})
		),
		FunctionImpl.make(messages, 'list', () =>
			Effect.gen(function* () {
				const { _id } = yield* CurrentUser;
				return yield* listMessages(_id);
			})
		),
		FunctionImpl.make(messages, 'listAs', ({ userId }) =>
			Effect.gen(function* () {
				const { _id } = yield* QueryCtx.use(actingUser(userId));
				return yield* listMessages(_id);
			})
		),
		FunctionImpl.make(messages, 'markMessageSettled', ({ messageId }) =>
			Effect.gen(function* () {
				const ctx = yield* MutationCtx;
				if (yield* unsettledMessageOfLiveAuthor(ctx, messageId)) {
					yield* settleMessage(ctx, messageId);
				}
				return null;
			})
		),
		FunctionImpl.make(messages, 'publishedAs', ({ userId, after, before, limit }) =>
			Effect.gen(function* () {
				const ctx = yield* QueryCtx;
				yield* actingUser(userId)(ctx);
				const { page, hasMore } = yield* Effect.promise(() =>
					getPage(ctx, {
						table: 'messages',
						index: 'by_quotaSettledAt',
						schema,
						startIndexKey: [after.at, ...(after.row ?? [])],
						startInclusive: after.row === undefined,
						endIndexKey: [before],
						endInclusive: false,
						absoluteMaxRows: limit
					})
				);
				const published = page.map((message) => ({
					position: {
						at: message.quotaSettledAt ?? after.at,
						row: [message._creationTime, message._id]
					},
					messageId: message._id,
					userId: message.userId,
					body: message.body
				}));
				return {
					messages: published,
					next: hasMore ? (published.at(-1)?.position ?? null) : null
				};
			})
		),
		FunctionImpl.make(messages, 'removeMessage', ({ messageId }) =>
			Effect.gen(function* () {
				const ctx = yield* MutationCtx;
				const message = yield* Effect.promise(() => ctx.db.get('messages', messageId));
				if (message) yield* Effect.promise(() => ctx.db.delete('messages', messageId));
				return null;
			})
		),
		FunctionImpl.make(messages, 'send', ({ body }) =>
			Effect.gen(function* () {
				return yield* sendMessage(body);
			})
		),
		FunctionImpl.make(messages, 'sendAs', ({ userId, body }) =>
			Effect.gen(function* () {
				const user = yield* MutationCtx.use(actingUser(userId));
				return yield* Effect.provideService(sendMessage(body), CurrentUser, user);
			})
		)
	]),
	Layer.provide(RequireUserImpl),
	GroupImpl.finalize
);
