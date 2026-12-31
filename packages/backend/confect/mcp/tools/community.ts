import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import * as Tool from 'effect/ai/Tool';
import * as Toolkit from 'effect/ai/Toolkit';
import type refs from '../../_generated/refs';
import { MutationRunner, QueryRunner } from '../../_generated/services';
import { CommunityRefusalCodec, RateLimitedCodec, UnauthenticatedCodec } from '../../errorCodecs';
import { McpPrincipal } from '../access';
import { defineEvent } from '../events';

export const ListCommunityMessages = Tool.make('list_community_messages', {
	description: 'Lists the latest 100 messages of the community chat, oldest first.',
	success: Schema.Struct({
		messages: Schema.Array(
			Schema.Struct({
				messageId: Schema.String,
				userId: Schema.String,
				author: Schema.String,
				body: Schema.String,
				sentAt: Schema.Finite
			})
		)
	}),
	failure: UnauthenticatedCodec,
	dependencies: [McpPrincipal, QueryRunner]
})
	.annotate(Tool.Title, 'List community messages')
	.annotate(Tool.Readonly, true)
	.annotate(Tool.Destructive, false)
	.annotate(Tool.Idempotent, true)
	.annotate(Tool.OpenWorld, false);

export const PostCommunityMessage = Tool.make('post_community_message', {
	description: 'Posts one message to the community chat as the signed-in user.',
	parameters: Schema.Struct({ body: Schema.String }),
	success: Schema.Struct({ messageId: Schema.String }),
	failure: Schema.Union([CommunityRefusalCodec, RateLimitedCodec, UnauthenticatedCodec]),
	dependencies: [McpPrincipal, MutationRunner]
})
	.annotate(Tool.Title, 'Post community message')
	.annotate(Tool.Destructive, false)
	.annotate(Tool.OpenWorld, false);

export const CommunityTools = Toolkit.make(ListCommunityMessages, PostCommunityMessage);

export const CommunityToolsLive = (functions: typeof refs) =>
	CommunityTools.toLayer({
		list_community_messages: () =>
			Effect.gen(function* () {
				const principal = yield* McpPrincipal;
				const queries = yield* QueryRunner;
				const messages = yield* queries
					.runQuery(functions.internal.messages.listAs, { userId: principal.userId })
					.pipe(Effect.catchTag('SchemaError', Effect.die));
				return {
					messages: messages.map((message) => ({
						messageId: message._id,
						userId: message.userId,
						author: message.author,
						body: message.body,
						sentAt: message._creationTime
					}))
				};
			}),
		post_community_message: ({ body }) =>
			Effect.gen(function* () {
				const principal = yield* McpPrincipal;
				const mutations = yield* MutationRunner;
				return yield* mutations
					.runMutation(functions.internal.messages.sendAs, { userId: principal.userId, body })
					.pipe(Effect.catchTag('SchemaError', Effect.die));
			})
	});

const PREVIEW_LENGTH = 200;

export const CommunityMessagePosted = defineEvent({
	name: 'community_message.posted',
	title: 'Community message posted',
	description:
		'Fires when a message appears in the community chat, messages of the subscribing account included. The preview holds the first 200 characters, list_community_messages returns the full text.',
	reads: ListCommunityMessages,
	arguments: {},
	payload: {
		messageId: Schema.String,
		userId: Schema.String,
		preview: Schema.String
	},
	poll: (functions, _args, window) =>
		Effect.gen(function* () {
			const { userId } = yield* McpPrincipal;
			const queries = yield* QueryRunner;
			const { messages, hasMore } = yield* queries
				.runQuery(functions.internal.messages.publishedAs, { userId, ...window })
				.pipe(Effect.catchTag('SchemaError', Effect.die));
			return {
				events: messages.map((message) => ({
					position: message.position,
					eventId: message.messageId,
					data: {
						messageId: message.messageId,
						userId: message.userId,
						preview: Array.from(message.body).slice(0, PREVIEW_LENGTH).join('')
					}
				})),
				hasMore
			};
		})
});
