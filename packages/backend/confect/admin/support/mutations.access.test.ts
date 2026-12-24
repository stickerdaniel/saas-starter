// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest } from 'convex-test';
import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components, internal } from '../../../convex/_generated/api';
import schema from '../../../convex/schema';
import authSchema from '../../../convex-components/betterAuth/schema';
import { preloadComponent } from '../../convexComponents.fixtures';
import { convexModules, preloadModules } from '../../convexTest.modules';
import { MAX_MESSAGE_FILES, MAX_MESSAGE_LENGTH } from '../../constants';
import { closeSupportThread } from '../../support/threadLifecycle';
import { ADMIN_ERROR_CODES, createAdminError } from '../errors';
import { ADMIN_SUPPORT_ERROR_CODES } from './errors';

const betterAuthModules = await preloadModules(
	import.meta.glob('../../../convex-components/betterAuth/**/*.ts')
);
const agentComponent = await preloadComponent.agent();

const harness = () => {
	const t = convexTest(schema, convexModules);
	t.registerComponent('betterAuth', authSchema, betterAuthModules);
	agentComponent.register(t);
	return t;
};
type Harness = ReturnType<typeof harness>;
type Caller = Pick<Harness, 'mutation'>;

async function createUser(t: Harness, role: 'user' | 'admin', email: string) {
	const now = Date.now();
	const user = (await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'user',
			data: { name: 'Ada', email, emailVerified: true, role, createdAt: now, updatedAt: now }
		}
	})) as { _id: string };
	return user._id;
}

async function signIn(t: Harness, role: 'user' | 'admin', email: string) {
	const now = Date.now();
	const userId = await createUser(t, role, email);
	const session = (await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'session',
			data: {
				userId,
				token: crypto.randomUUID(),
				expiresAt: now + 60_000,
				createdAt: now,
				updatedAt: now
			}
		}
	})) as { _id: string };
	return { userId, caller: t.withIdentity({ subject: userId, sessionId: session._id }) };
}

async function refusal(call: Promise<unknown>) {
	const error = await call.then(
		() => undefined,
		(reason: unknown) => reason
	);
	if (!(error instanceof ConvexError)) throw new Error(`Expected a ConvexError, got ${error}`);
	return error.data;
}

const { mutations } = api.admin.support;

const calls = (caller: Caller) => [
	caller.mutation(mutations.addInternalUserNote, { userId: 'customer_1', content: 'Refunded' }),
	caller.mutation(mutations.sendAdminReply, { threadId: 'thread_1', prompt: 'Hello' }),
	caller.mutation(mutations.updateThreadAssignment, { threadId: 'thread_1' }),
	caller.mutation(mutations.updateThreadPriority, { threadId: 'thread_1', priority: 'high' }),
	caller.mutation(mutations.updateThreadStatus, { threadId: 'thread_1', status: 'done' }),
	caller.mutation(mutations.sendAdminReply, {
		threadId: 'thread_1',
		prompt: 'Hello',
		fileIds: undefined
	}),
	caller.mutation(mutations.updateThreadAssignment, {
		threadId: 'thread_1',
		adminUserId: undefined
	}),
	caller.mutation(mutations.updateThreadPriority, { threadId: 'thread_1', priority: undefined })
];

const seedThread = (t: Harness) =>
	t.run((ctx) =>
		ctx.db.insert('supportThreads', {
			threadId: 'thread_1',
			userId: 'customer_1',
			status: 'open',
			isHandedOff: true,
			awaitingAdminResponse: true,
			createdAt: 1,
			updatedAt: 2
		})
	);

const snapshot = (t: Harness) =>
	t.run(async (ctx) => ({
		threads: await ctx.db.query('supportThreads').take(1_000),
		notes: await ctx.db.query('internalUserNotes').take(1_000),
		scheduled: await ctx.db.system.query('_scheduled_functions').take(1_000)
	}));

const scheduled = (t: Harness) =>
	t.run(async (ctx) =>
		(await ctx.db.system.query('_scheduled_functions').take(1_000)).map((job) => ({
			name: job.name,
			args: job.args
		}))
	);

describe('admin support mutations access', () => {
	it('refuses an anonymous caller on every mutation without writing', async () => {
		const t = harness();
		await seedThread(t);
		const before = await snapshot(t);

		const refusals = await Promise.all(calls(t).map(refusal));

		expect(refusals).toEqual(Array(8).fill('Unauthenticated'));
		expect(await snapshot(t)).toEqual(before);
	});

	it('refuses a signed-in non-admin on every mutation without writing', async () => {
		const t = harness();
		await seedThread(t);
		const user = await signIn(t, 'user', 'user@example.com');
		const before = await snapshot(t);

		const refusals = await Promise.all(calls(user.caller).map(refusal));

		expect(refusals).toEqual(
			Array(8).fill(createAdminError(ADMIN_ERROR_CODES.accessRequired).data)
		);
		expect(await snapshot(t)).toEqual(before);
	});
});

describe('admin support mutation refusals', () => {
	it('refuses an unknown thread on every thread mutation without writing', async () => {
		const t = harness();
		const admin = await signIn(t, 'admin', 'admin@example.com');
		const assignee = await signIn(t, 'admin', 'assignee@example.com');
		const before = await snapshot(t);
		const threadId = 'thread_missing';

		const refusals = await Promise.all(
			[
				admin.caller.mutation(mutations.sendAdminReply, { threadId, prompt: 'Hello' }),
				admin.caller.mutation(mutations.updateThreadAssignment, {
					threadId,
					adminUserId: assignee.userId
				}),
				admin.caller.mutation(mutations.updateThreadPriority, { threadId, priority: 'low' }),
				admin.caller.mutation(mutations.updateThreadStatus, { threadId, status: 'done' })
			].map(refusal)
		);

		expect(refusals).toEqual(Array(4).fill({ code: ADMIN_SUPPORT_ERROR_CODES.threadNotFound }));
		expect(await snapshot(t)).toEqual(before);
	});

	it('refuses an empty or oversized reply and an empty note without writing', async () => {
		const t = harness();
		await seedThread(t);
		const admin = await signIn(t, 'admin', 'admin@example.com');
		const before = await snapshot(t);

		const empty = await refusal(
			admin.caller.mutation(mutations.sendAdminReply, { threadId: 'thread_1', prompt: '  ' })
		);
		const tooLong = await refusal(
			admin.caller.mutation(mutations.sendAdminReply, {
				threadId: 'thread_1',
				prompt: 'a'.repeat(MAX_MESSAGE_LENGTH + 1)
			})
		);
		const emptyNote = await refusal(
			admin.caller.mutation(mutations.addInternalUserNote, { userId: 'customer_1', content: ' ' })
		);

		expect(empty).toEqual({ code: ADMIN_SUPPORT_ERROR_CODES.emptyMessage });
		expect(JSON.stringify(tooLong)).toBe(
			JSON.stringify({ code: ADMIN_SUPPORT_ERROR_CODES.messageTooLong, maxLength: 2000 })
		);
		expect(emptyNote).toEqual({ code: ADMIN_SUPPORT_ERROR_CODES.emptyNote });
		expect(await snapshot(t)).toEqual(before);
	});

	it('refuses more file ids than the cap before the thread check and any file lookup or write', async () => {
		const t = harness();
		await seedThread(t);
		const admin = await signIn(t, 'admin', 'admin@example.com');
		const before = await snapshot(t);

		const refusals = await Promise.all(
			['thread_1', 'thread_missing'].map((threadId) =>
				refusal(
					admin.caller.mutation(mutations.sendAdminReply, {
						threadId,
						prompt: 'Files',
						fileIds: Array(MAX_MESSAGE_FILES + 1).fill('file_1')
					})
				)
			)
		);

		expect(refusals).toEqual(
			Array(2).fill({ code: ADMIN_SUPPORT_ERROR_CODES.tooManyFiles, maxFiles: MAX_MESSAGE_FILES })
		);
		expect(await snapshot(t)).toEqual(before);
	});

	it('lets a reply with exactly the cap of file ids reach the thread check', async () => {
		const t = harness();
		const admin = await signIn(t, 'admin', 'admin@example.com');

		await expect(
			refusal(
				admin.caller.mutation(mutations.sendAdminReply, {
					threadId: 'thread_missing',
					prompt: 'Files',
					fileIds: Array(MAX_MESSAGE_FILES).fill('file_1')
				})
			)
		).resolves.toEqual({ code: ADMIN_SUPPORT_ERROR_CODES.threadNotFound });
	});

	it('refuses an assignee who is not an admin without writing', async () => {
		const t = harness();
		await seedThread(t);
		const admin = await signIn(t, 'admin', 'admin@example.com');
		const userId = await createUser(t, 'user', 'user@example.com');
		const before = await snapshot(t);

		const refusals = await Promise.all(
			[userId, 'missing_user', ''].map((adminUserId) =>
				refusal(
					admin.caller.mutation(mutations.updateThreadAssignment, {
						threadId: 'thread_1',
						adminUserId
					})
				)
			)
		);

		expect(refusals).toEqual(Array(3).fill({ code: ADMIN_SUPPORT_ERROR_CODES.assigneeNotAdmin }));
		expect(await snapshot(t)).toEqual(before);
	});
});

const seedAgentThread = (t: Harness) =>
	t.run(async (ctx) => {
		const { _id: threadId } = await ctx.runMutation(components.agent.threads.createThread, {
			userId: 'anon_visitor'
		});
		await ctx.db.insert('supportThreads', {
			threadId,
			userId: 'anon_visitor',
			status: 'open',
			isHandedOff: true,
			awaitingAdminResponse: true,
			createdAt: 1,
			updatedAt: 2
		});
		return threadId;
	});

async function storeFile(t: Harness, ownerId: string | undefined, hash: string) {
	const storageId = await t.run((ctx) =>
		ctx.storage.store(new Blob([hash], { type: 'text/plain' }))
	);
	const { fileId } = await t.mutation(components.agent.files.addFile, {
		storageId,
		hash,
		filename: `${hash}.txt`,
		mediaType: 'text/plain'
	});
	if (ownerId !== undefined) {
		await t.run((ctx) => ctx.db.insert('fileOwners', { fileId, ownerId }));
	}
	return fileId;
}

describe('admin reply attachments', () => {
	const fileParts = async (t: Harness, threadId: string) => {
		const { page } = await t.query(components.agent.messages.listMessagesByThreadId, {
			threadId,
			order: 'asc',
			paginationOpts: { numItems: 10, cursor: null }
		});
		return page.flatMap(({ message }) =>
			Array.isArray(message?.content)
				? message.content.flatMap((part) => (part.type === 'file' ? [part.filename] : []))
				: []
		);
	};

	it("refuses a visitor's file and an ownerless file in an admin reply without writing", async () => {
		const t = harness();
		const threadId = await seedAgentThread(t);
		const admin = await signIn(t, 'admin', 'admin@example.com');
		const visitorFile = await storeFile(t, 'anon_visitor', 'visitor');
		const ownerlessFile = await storeFile(t, undefined, 'ownerless');
		const before = await snapshot(t);

		for (const fileId of [visitorFile, ownerlessFile]) {
			const refused = await refusal(
				admin.caller.mutation(mutations.sendAdminReply, {
					threadId,
					prompt: 'Files',
					fileIds: [fileId]
				})
			);
			expect(refused).toEqual({ code: ADMIN_SUPPORT_ERROR_CODES.attachmentUnavailable });
		}
		expect(await snapshot(t)).toEqual(before);
		expect(await fileParts(t, threadId)).toEqual([]);
	});

	it('sends a file the admin uploaded', async () => {
		const t = harness();
		const threadId = await seedAgentThread(t);
		const admin = await signIn(t, 'admin', 'admin@example.com');
		const adminFile = await storeFile(t, admin.userId, 'admin');

		await admin.caller.mutation(mutations.sendAdminReply, {
			threadId,
			prompt: 'Files',
			fileIds: [adminFile]
		});

		expect(await fileParts(t, threadId)).toEqual(['admin.txt']);
	});
});

describe('admin support mutations as an admin', () => {
	it('closes, prioritizes and assigns a thread', async () => {
		const t = harness();
		const threadDoc = await seedThread(t);
		const admin = await signIn(t, 'admin', 'admin@example.com');
		const cancel = {
			name: 'admin/support/notifications:cancelPendingNotification',
			args: [{ threadId: 'thread_1' }]
		};

		await admin.caller.mutation(mutations.updateThreadPriority, {
			threadId: 'thread_1',
			priority: 'high'
		});
		expect(await scheduled(t)).toEqual([]);
		await admin.caller.mutation(mutations.updateThreadStatus, {
			threadId: 'thread_1',
			status: 'open'
		});
		expect(await scheduled(t)).toEqual([]);
		await admin.caller.mutation(mutations.updateThreadStatus, {
			threadId: 'thread_1',
			status: 'done'
		});
		expect(await scheduled(t)).toEqual([]);
		await admin.caller.mutation(mutations.updateThreadAssignment, {
			threadId: 'thread_1',
			adminUserId: admin.userId
		});

		expect(await scheduled(t)).toEqual([cancel]);
		expect(await t.run((ctx) => ctx.db.get('supportThreads', threadDoc))).toMatchObject({
			status: 'done',
			priority: 'high',
			assignedTo: admin.userId
		});
	});

	it('clears the priority and the assignee given explicit undefined', async () => {
		const t = harness();
		const threadDoc = await seedThread(t);
		const admin = await signIn(t, 'admin', 'admin@example.com');
		await t.run((ctx) =>
			ctx.db.patch('supportThreads', threadDoc, { priority: 'high', assignedTo: admin.userId })
		);

		await admin.caller.mutation(mutations.updateThreadPriority, {
			threadId: 'thread_1',
			priority: undefined
		});
		await admin.caller.mutation(mutations.updateThreadAssignment, {
			threadId: 'thread_1',
			adminUserId: undefined
		});

		const thread = await t.run((ctx) => ctx.db.get('supportThreads', threadDoc));
		expect(thread).not.toHaveProperty('priority');
		expect(thread).not.toHaveProperty('assignedTo');
		expect(await scheduled(t)).toEqual([]);
	});

	it('stores a trimmed internal note under the signed-in admin', async () => {
		const t = harness();
		const admin = await signIn(t, 'admin', 'admin@example.com');

		await admin.caller.mutation(mutations.addInternalUserNote, {
			userId: 'customer_1',
			content: '  Refunded March  '
		});

		expect(await t.run((ctx) => ctx.db.query('internalUserNotes').take(1_000))).toMatchObject([
			{ userId: 'customer_1', adminUserId: admin.userId, content: 'Refunded March' }
		]);
	});
});

describe('closing a support ticket', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	const reason = 'Fixed in the latest release';

	const seedPendingNotification = (t: Harness, threadId: string) =>
		t.run(async (ctx) => {
			const notificationId = await ctx.db.insert('pendingAdminNotifications', {
				threadId,
				isReopen: false,
				notificationType: 'newTickets',
				scheduledFor: Date.now() + 240_000,
				messageIds: [],
				createdAt: Date.now()
			});
			const scheduledFnId = await ctx.scheduler.runAfter(
				240_000,
				internal.admin.support.notifications.sendPendingAdminNotification,
				{ notificationId }
			);
			await ctx.db.patch('pendingAdminNotifications', notificationId, { scheduledFnId });
		});

	const ticket = async (admin: Awaited<ReturnType<typeof signIn>>, threadId: string) => {
		const details = await admin.caller.query(api.admin.support.queries.getThreadForAdmin, {
			threadId
		});
		return details.supportMetadata;
	};

	const closeByCommand = (t: Harness, threadId: string, shown = reason) =>
		t.mutation(internal.admin.support.mutations.closeThread, { threadId, reason: shown });

	it.each([
		{
			from: 'the dashboard',
			close: (_t: Harness, admin: Caller, threadId: string) =>
				admin.mutation(mutations.updateThreadStatus, { threadId, status: 'done' }),
			shown: undefined
		},
		{
			from: 'the command',
			close: (t: Harness, _admin: Caller, threadId: string) => closeByCommand(t, threadId),
			shown: reason
		},
		{
			from: 'another mutation',
			close: (t: Harness, _admin: Caller, threadId: string) =>
				t.run((ctx) => closeSupportThread(ctx, { threadId, reason })),
			shown: reason
		}
	])('settles the ticket and its pending mail in one step from $from', async ({ close, shown }) => {
		const t = harness();
		const threadId = await seedAgentThread(t);
		await seedPendingNotification(t, threadId);
		const admin = await signIn(t, 'admin', 'admin@example.com');

		await close(t, admin.caller, threadId);

		const closed = await ticket(admin, threadId);
		expect(closed.status).toBe('done');
		expect(closed.closeReason).toBe(shown);
		const { pending, jobs } = await t.run(async (ctx) => ({
			pending: await ctx.db.query('pendingAdminNotifications').take(10),
			jobs: await ctx.db.system.query('_scheduled_functions').take(10)
		}));
		expect(pending).toEqual([]);
		expect(jobs.map((job) => job.state.kind)).toEqual(['canceled']);
	});

	it('changes nothing on a second call', async () => {
		const t = harness();
		const threadId = await seedAgentThread(t);
		await closeByCommand(t, threadId);
		const before = await snapshot(t);
		vi.advanceTimersByTime(1_000);

		await closeByCommand(t, threadId, 'Another reason');

		expect(await snapshot(t)).toEqual(before);
	});

	it('shows the newest customer message on the first and on a second call', async () => {
		const t = harness();
		const threadId = await seedAgentThread(t);
		const { messages } = await t.mutation(components.agent.messages.addMessages, {
			threadId,
			messages: [
				{ message: { role: 'user', content: 'The export is empty' } },
				{ message: { role: 'user', content: 'It also fails for my team' } },
				{ message: { role: 'user', content: 'Talk to support' } },
				{ message: { role: 'assistant', content: 'We are looking into it' } }
			]
		});
		const shown = {
			newestCustomerMessage: {
				sentAt: new Date(messages[1]._creationTime).toISOString(),
				text: 'It also fails for my team',
				attachments: 0
			}
		};

		expect(await closeByCommand(t, threadId)).toEqual(shown);
		expect(await closeByCommand(t, threadId)).toEqual(shown);
	});

	it('shows a customer message that holds only an attachment', async () => {
		const t = harness();
		const threadId = await seedAgentThread(t);
		const fileId = await storeFile(t, 'anon_visitor', 'screenshot');
		await t.mutation(components.agent.messages.addMessages, {
			threadId,
			messages: [
				{
					message: {
						role: 'user',
						content: [{ type: 'file', data: 'https://files.test/a', mediaType: 'text/plain' }]
					},
					fileIds: [fileId]
				}
			]
		});

		expect(await closeByCommand(t, threadId)).toMatchObject({
			newestCustomerMessage: { text: '', attachments: 1 }
		});
	});

	it('shows null when the customer wrote nothing', async () => {
		const t = harness();
		const threadId = await seedAgentThread(t);

		expect(await closeByCommand(t, threadId)).toEqual({ newestCustomerMessage: null });
	});

	it('reports an unknown ticket', async () => {
		const t = harness();

		expect(await refusal(closeByCommand(t, 'thread_missing'))).toEqual({
			code: ADMIN_SUPPORT_ERROR_CODES.threadNotFound
		});
	});

	it('takes the ticket out of the waiting count until an admin opens it again', async () => {
		const t = harness();
		const threadId = await seedAgentThread(t);
		const admin = await signIn(t, 'admin', 'admin@example.com');
		const waiting = () =>
			admin.caller.query(api.admin.support.queries.getAwaitingResponseCount, {});
		expect(await waiting()).toBe(1);

		await closeByCommand(t, threadId);
		expect(await waiting()).toBe(0);

		await admin.caller.mutation(mutations.updateThreadStatus, { threadId, status: 'open' });
		expect(await waiting()).toBe(1);
	});

	it('drops the reason when an admin opens the ticket again', async () => {
		const t = harness();
		const threadId = await seedAgentThread(t);
		const admin = await signIn(t, 'admin', 'admin@example.com');
		await closeByCommand(t, threadId);

		await admin.caller.mutation(mutations.updateThreadStatus, { threadId, status: 'open' });

		const opened = await ticket(admin, threadId);
		expect(opened.status).toBe('open');
		expect(opened).not.toHaveProperty('closeReason');
	});
});

describe('admin support notification delivery without identity', () => {
	const seedNotification = (t: Harness) =>
		t.run((ctx) =>
			ctx.db.insert('pendingAdminNotifications', {
				threadId: 'thread_1',
				isReopen: false,
				notificationType: 'newTickets',
				scheduledFor: 1,
				messageIds: [],
				createdAt: 1
			})
		);

	it('refuses to enqueue a recipient for an unclaimed notification', async () => {
		const t = harness();
		const notificationId = await seedNotification(t);

		await expect(
			t.mutation(internal.admin.support.notificationDelivery.enqueueRecipient, {
				notificationId,
				generation: 'generation_1',
				claimToken: 'claim_1',
				email: 'admin@example.com',
				isReopen: false,
				isBareHandoff: false,
				userName: 'Ada',
				messages: [{ text: 'Hello', timestamp: '10:00' }],
				threadId: 'thread_1'
			})
		).resolves.toBe(false);
		expect(await t.run((ctx) => ctx.db.query('supportNotificationReceipts').take(1_000))).toEqual(
			[]
		);
	});

	it('deletes one page of receipts and schedules the rest 250 ms later', async () => {
		const t = harness();
		const notificationId = await seedNotification(t);
		await t.run(async (ctx) => {
			for (let index = 0; index < 101; index++)
				await ctx.db.insert('supportNotificationReceipts', {
					notificationId,
					generation: 'generation_1',
					email: `admin${String(index).padStart(3, '0')}@example.com`
				});
		});

		const start = Date.now();
		await expect(
			t.mutation(internal.admin.support.notificationDelivery.cleanupReceipts, {
				notificationId,
				cursor: null
			})
		).resolves.toBeNull();
		const end = Date.now();

		const remaining = await t.run((ctx) => ctx.db.query('supportNotificationReceipts').take(1_000));
		expect(remaining).toHaveLength(1);
		const jobs = await t.run((ctx) => ctx.db.system.query('_scheduled_functions').take(1_000));
		expect(jobs).toMatchObject([
			{
				name: 'admin/support/notificationDelivery:cleanupReceipts',
				args: [{ notificationId, cursor: expect.any(String) }]
			}
		]);
		expect(jobs[0].scheduledTime).toBeGreaterThanOrEqual(start + 250);
		expect(jobs[0].scheduledTime).toBeLessThanOrEqual(end + 250);
	});
});
