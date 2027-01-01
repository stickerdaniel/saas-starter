import { ConvexError } from 'convex/values';
import type { Doc } from '../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../convex/_generated/server';
import { components, internal } from '../../convex/_generated/api';
import { buildSupportMessageDenormalization, buildSupportSearchText } from './denormalization';
import type { SupportLatestThreadMessage } from './denormalization';
import { supportAgent } from './agent';
import type { SupportOwnerIdentity } from './ownership';
import { limitSupportOwner } from './ownerRateLimit';
import { createRateLimitError } from './types';
import { normalizeSupportPageRoute } from '../../shared/shared/support-page-route';
import { ensureCaptureStart } from '../admin/journey/capture';
import { ADMIN_SUPPORT_ERROR_CODES } from '../admin/support/errors';
import { isVisitor } from '../utils/visitor';

export async function limitSupportThreadCreate(
	ctx: MutationCtx,
	owner: SupportOwnerIdentity
): Promise<void> {
	const status = await limitSupportOwner(ctx, owner, 'supportThreadCreateAnon');
	if (!status.ok) throw createRateLimitError(status.retryAfter);
}

export async function getLatestCompletedThreadMessage(
	ctx: QueryCtx,
	threadId: string
): Promise<SupportLatestThreadMessage | undefined> {
	const messages = await ctx.runQuery(components.agent.messages.listMessagesByThreadId, {
		threadId,
		order: 'desc',
		statuses: ['success'],
		excludeToolMessages: true,
		paginationOpts: { numItems: 1, cursor: null }
	});

	return messages.page[0];
}

export async function getSupportOwnerProfile(
	ctx: QueryCtx | MutationCtx,
	resolvedUserId: string,
	isAnonymous: boolean
): Promise<{ userName?: string; userEmail?: string }> {
	if (isAnonymous) {
		return { userName: undefined, userEmail: undefined };
	}

	try {
		const user = await ctx.runQuery(components.betterAuth.adapter.findOne, {
			model: 'user',
			where: [{ field: '_id', operator: 'eq', value: resolvedUserId }],
			select: ['name', 'email', 'isAnonymous']
		});
		if (user && !isVisitor(user)) {
			return { userName: user.name, userEmail: user.email };
		}
	} catch {
		console.log({ code: 'support_user_unavailable', userId: resolvedUserId });
	}

	return { userName: undefined, userEmail: undefined };
}

export async function createSupportThreadRecord(
	ctx: MutationCtx,
	args: {
		resolvedUserId: string;
		isAnonymous: boolean;
		title: string;
		summary: string;
		pageUrl?: string;
		isWarm?: boolean;
		awaitingAdminResponse: boolean;
	}
): Promise<{ threadId: string; notificationEmail?: string }> {
	const { threadId } = await supportAgent.createThread(ctx, {
		userId: args.resolvedUserId,
		title: args.title,
		summary: args.summary
	});

	const { userName, userEmail } = await getSupportOwnerProfile(
		ctx,
		args.resolvedUserId,
		args.isAnonymous
	);
	const now = Date.now();

	await ctx.db.insert('supportThreads', {
		threadId,
		userId: args.resolvedUserId,
		isWarm: args.isWarm,
		status: 'open',
		// A thread with no message yet is not a ticket. The mode is latched on
		// the first message instead, so an abandoned draft never reaches the
		// admin lists, which select on this flag alone.
		isHandedOff: false,
		awaitingAdminResponse: args.awaitingAdminResponse,
		assignedTo: undefined,
		priority: undefined,
		pageUrl: normalizeSupportPageRoute(args.pageUrl),
		createdAt: now,
		updatedAt: now,
		notificationEmail: userEmail,
		searchText: buildSupportSearchText({
			title: args.title,
			summary: args.summary,
			userName,
			userEmail,
			notificationEmail: userEmail
		}),
		title: args.title,
		summary: args.summary,
		lastMessage: undefined,
		lastMessageAt: undefined,
		lastMessageRole: undefined,
		lastAgentName: undefined,
		userName,
		userEmail
	});

	return { threadId, notificationEmail: userEmail };
}

export async function syncSupportLastMessage(ctx: MutationCtx, threadId: string): Promise<void> {
	const supportThread = await ctx.db
		.query('supportThreads')
		.withIndex('by_thread', (q) => q.eq('threadId', threadId))
		.first();

	if (!supportThread) {
		console.log(`[syncLastMessage] No supportThread found for: ${threadId}`);
		return;
	}

	const latestMessage = await getLatestCompletedThreadMessage(ctx, threadId);
	const patch = buildSupportMessageDenormalization({
		title: supportThread.title,
		summary: supportThread.summary,
		userName: supportThread.userName,
		userEmail: supportThread.userEmail,
		notificationEmail: supportThread.notificationEmail,
		latestMessage
	});

	await ctx.db.patch('supportThreads', supportThread._id, { ...patch, updatedAt: Date.now() });
}

/**
 * Record the owner's first contact in a thread: their first ordinary message
 * or their handoff request. Callers have verified the owner, anonymous
 * included. Set once and never overwritten, so later replies leave it alone.
 */
export async function recordFirstSupportContact(
	ctx: MutationCtx,
	supportThread: Doc<'supportThreads'>,
	at: number
): Promise<void> {
	if (supportThread.firstUserMessageAt !== undefined) return;
	await ctx.db.patch('supportThreads', supportThread._id, { firstUserMessageAt: at });
	await ensureCaptureStart(ctx, 'support');
}

export async function closeSupportThread(
	ctx: MutationCtx,
	{ threadId, reason }: { threadId: string; reason?: string }
): Promise<void> {
	const supportThread = await ctx.db
		.query('supportThreads')
		.withIndex('by_thread', (q) => q.eq('threadId', threadId))
		.first();
	if (!supportThread) throw new ConvexError({ code: ADMIN_SUPPORT_ERROR_CODES.threadNotFound });
	if (supportThread.status === 'done') return;

	await ctx.db.patch('supportThreads', supportThread._id, {
		status: 'done',
		closeReason: reason,
		updatedAt: Date.now()
	});
	await ctx.runMutation(internal.admin.support.notifications.cancelPendingNotification, {
		threadId
	});
}
