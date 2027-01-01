import { saveMessage } from '@convex-dev/agent';
import { FunctionImpl, GroupImpl } from '../../_generated/server';
import type { AssistantContent, FilePart, TextPart } from 'ai';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { components } from '../../../convex/_generated/api';
import type { Doc } from '../../../convex/_generated/dataModel';
import type { MutationCtx as ConvexMutationCtx } from '../../../convex/_generated/server';
import refs from '../../_generated/refs';
import { MutationCtx, QueryRunner, Scheduler } from '../../_generated/services';
import { MAX_MESSAGE_FILES, MAX_MESSAGE_LENGTH } from '../../constants';
import { AdminSupportRefusal } from '../../errorCodecs';
import { requireOwnedFiles } from '../../files/owners';
import RequireAdminImpl from '../../middleware/RequireAdmin.impl';
import { CurrentUser } from '../../middleware/RequireUser.spec';
import { notificationDelay } from '../../support/notificationPreferences';
import { closeSupportThread, syncSupportLastMessage } from '../../support/threadLifecycle';
import { ADMIN_SUPPORT_ERROR_CODES } from './errors';
import mutations from './mutations.spec';
import type {
	AdminReplyArgsSchema,
	InternalNoteArgsSchema,
	ThreadAssignmentArgsSchema,
	ThreadCloseArgsSchema,
	ThreadPriorityArgsSchema,
	ThreadStatusArgsSchema
} from './schemas';

const withCtx = <A>(run: (ctx: ConvexMutationCtx) => Promise<A>) =>
	MutationCtx.use((ctx) => Effect.promise(() => run(ctx)));

const refuse = (refusal: AdminSupportRefusal['refusal']) =>
	Effect.fail(new AdminSupportRefusal({ refusal }));

const requireSupportThread = (threadId: string) =>
	Effect.gen(function* () {
		const supportThread = yield* withCtx((ctx) =>
			ctx.db
				.query('supportThreads')
				.withIndex('by_thread', (q) => q.eq('threadId', threadId))
				.first()
		);
		if (!supportThread) return yield* refuse({ code: ADMIN_SUPPORT_ERROR_CODES.threadNotFound });
		return supportThread;
	});

const cancelPendingNotification = (threadId: string) =>
	Effect.gen(function* () {
		yield* (yield* Scheduler).runAfter(
			Duration.zero,
			refs.internal.admin.support.notifications.cancelPendingNotification,
			{ threadId }
		);
	});

/**
 * Adds a reply to the next mail for the customer. The first one goes out at
 * once. Replies within the cooldown of a mail share one job at its end.
 */
const queueReplyMail = (supportThread: Doc<'supportThreads'>, messageId: string) =>
	Effect.gen(function* () {
		if (!supportThread.notificationEmail) return undefined;
		const queued = supportThread.pendingReplyMail;
		const messageIds = [...(queued?.messageIds ?? []), messageId];
		if (queued) {
			const job = yield* withCtx((ctx) => ctx.db.system.get(queued.scheduledFnId));
			if (job?.state.kind === 'pending') return { ...queued, messageIds };
		}
		const scheduledFnId = yield* (yield* Scheduler).runAfter(
			Duration.millis(notificationDelay(supportThread.notificationSentAt)),
			refs.internal.emails.send.sendAdminReplyNotification,
			{ supportThreadId: supportThread._id }
		);
		return { messageIds, scheduledFnId };
	});

const assignThread = ({ threadId, adminUserId }: typeof ThreadAssignmentArgsSchema.Type) =>
	Effect.gen(function* () {
		const supportThread = yield* requireSupportThread(threadId);
		if (adminUserId !== undefined) {
			const assignee = yield* withCtx(
				(ctx) =>
					ctx.runQuery(components.betterAuth.adapter.findOne, {
						model: 'user',
						where: [{ field: '_id', operator: 'eq', value: adminUserId }]
					}) as Promise<{ role?: string | null } | null>
			);
			if (assignee?.role !== 'admin') {
				return yield* refuse({ code: ADMIN_SUPPORT_ERROR_CODES.assigneeNotAdmin });
			}
		}
		yield* withCtx((ctx) =>
			ctx.db.patch('supportThreads', supportThread._id, {
				assignedTo: adminUserId,
				updatedAt: Date.now()
			})
		);
		if (adminUserId) yield* cancelPendingNotification(threadId);
		return null;
	});

const setThreadStatus = ({ threadId, status }: typeof ThreadStatusArgsSchema.Type) =>
	Effect.gen(function* () {
		if (status === 'done') {
			yield* withCtx((ctx) => closeSupportThread(ctx, { threadId }));
			return null;
		}
		const supportThread = yield* requireSupportThread(threadId);
		yield* withCtx((ctx) =>
			ctx.db.patch('supportThreads', supportThread._id, {
				status,
				closeReason: undefined,
				updatedAt: Date.now()
			})
		);
		return null;
	});

const closeAndShowNewestMessage = (args: typeof ThreadCloseArgsSchema.Type) =>
	Effect.gen(function* () {
		yield* withCtx((ctx) => closeSupportThread(ctx, args));
		const messageIds = yield* (yield* QueryRunner)
			.runQuery(refs.internal.admin.support.notifications.getRecentUserMessages, {
				threadId: args.threadId,
				limit: 1
			})
			.pipe(Effect.orDie);
		const [message] = yield* withCtx((ctx) =>
			ctx.runQuery(components.agent.messages.getMessagesByIds, { messageIds: [...messageIds] })
		);
		return {
			newestCustomerMessage: message
				? {
						sentAt: new Date(message._creationTime).toISOString(),
						text: message.text ?? '',
						attachments: message.fileIds?.length ?? 0
					}
				: null
		};
	});

const setThreadPriority = ({ threadId, priority }: typeof ThreadPriorityArgsSchema.Type) =>
	Effect.gen(function* () {
		const supportThread = yield* requireSupportThread(threadId);
		yield* withCtx((ctx) =>
			ctx.db.patch('supportThreads', supportThread._id, { priority, updatedAt: Date.now() })
		);
		return null;
	});

const replyAsAdmin = ({ threadId, prompt, fileIds }: typeof AdminReplyArgsSchema.Type) =>
	Effect.gen(function* () {
		if (!prompt.trim() && (!fileIds || fileIds.length === 0)) {
			return yield* refuse({ code: ADMIN_SUPPORT_ERROR_CODES.emptyMessage });
		}
		if (prompt.length > MAX_MESSAGE_LENGTH) {
			return yield* refuse({
				code: ADMIN_SUPPORT_ERROR_CODES.messageTooLong,
				maxLength: MAX_MESSAGE_LENGTH
			});
		}
		if (fileIds && fileIds.length > MAX_MESSAGE_FILES) {
			return yield* refuse({
				code: ADMIN_SUPPORT_ERROR_CODES.tooManyFiles,
				maxFiles: MAX_MESSAGE_FILES
			});
		}
		const supportThread = yield* requireSupportThread(threadId);
		const user = yield* CurrentUser;
		const fileParts = yield* MutationCtx.use((ctx) =>
			requireOwnedFiles(
				ctx,
				user._id,
				fileIds ?? [],
				new AdminSupportRefusal({
					refusal: { code: ADMIN_SUPPORT_ERROR_CODES.attachmentUnavailable }
				})
			)
		);
		const replyTimestamp = Date.now();
		const adminName = user.name || user.email || 'Admin';

		const result = yield* withCtx(async (ctx) => {
			let messageContent: string | AssistantContent = prompt.trim();
			if (fileIds && fileIds.length > 0) {
				const content: Array<TextPart | FilePart> = [];
				if (prompt.trim()) content.push({ type: 'text', text: prompt.trim() });
				content.push(...fileParts);
				messageContent = content;
			}
			return saveMessage(ctx, components.agent, {
				threadId,
				agentName: adminName,
				message: { role: 'assistant', content: messageContent },
				metadata: {
					provider: 'human',
					providerMetadata: {
						admin: {
							isAdminMessage: true,
							adminUserId: user._id,
							adminName,
							adminEmail: user.email
						}
					},
					...(fileIds?.length ? { fileIds } : {})
				}
			});
		});

		const shouldAutoAssign = !supportThread.assignedTo;
		const unreadAdminReplyCount = supportThread.hasUnreadAdminReply
			? (supportThread.unreadAdminReplyCount ?? 1) + 1
			: 1;
		const pendingReplyMail = yield* queueReplyMail(supportThread, result.messageId);

		yield* withCtx((ctx) =>
			ctx.db.patch('supportThreads', supportThread._id, {
				pendingReplyMail,
				awaitingAdminResponse: false,
				lastAdminReplyAt: replyTimestamp,
				lastAdminReplyMessageId: result.messageId,
				hasUnreadAdminReply: true,
				unreadAdminReplyCount,
				updatedAt: replyTimestamp,
				...(shouldAutoAssign && { assignedTo: user._id })
			})
		);

		yield* cancelPendingNotification(threadId);
		yield* withCtx(async (ctx) => {
			await syncSupportLastMessage(ctx, threadId);
		});
		return null;
	});

const addNote = ({ userId, content }: typeof InternalNoteArgsSchema.Type) =>
	Effect.gen(function* () {
		if (!content.trim()) return yield* refuse({ code: ADMIN_SUPPORT_ERROR_CODES.emptyNote });
		const user = yield* CurrentUser;
		yield* withCtx((ctx) =>
			ctx.db.insert('internalUserNotes', {
				userId,
				adminUserId: user._id,
				content: content.trim(),
				createdAt: Date.now()
			})
		);
		return null;
	});

export default GroupImpl.make(mutations).pipe(
	Layer.provide([
		FunctionImpl.make(mutations, 'addInternalUserNote', (args) =>
			Effect.gen(function* () {
				return yield* addNote(args);
			})
		),
		FunctionImpl.make(mutations, 'closeThread', (args) =>
			Effect.gen(function* () {
				return yield* closeAndShowNewestMessage(args);
			})
		),
		FunctionImpl.make(mutations, 'sendAdminReply', (args) =>
			Effect.gen(function* () {
				return yield* replyAsAdmin(args);
			})
		),
		FunctionImpl.make(mutations, 'updateThreadAssignment', (args) =>
			Effect.gen(function* () {
				return yield* assignThread(args);
			})
		),
		FunctionImpl.make(mutations, 'updateThreadPriority', (args) =>
			Effect.gen(function* () {
				return yield* setThreadPriority(args);
			})
		),
		FunctionImpl.make(mutations, 'updateThreadStatus', (args) =>
			Effect.gen(function* () {
				return yield* setThreadStatus(args);
			})
		)
	]),
	Layer.provide(RequireAdminImpl),
	GroupImpl.finalize
);
