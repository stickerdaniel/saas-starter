// @vitest-environment node
import type { SendEmailOptions } from '@convex-dev/resend';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components } from '../../convex/_generated/api';
import {
	createSession,
	createUser,
	harness,
	stubAuthEnv,
	type Harness
} from '../account/lifecycle.fixtures';
import { resend } from './resend';

const MINUTE = 60 * 1000;
const WINDOW = 30 * MINUTE;
const LONG_ANSWER = `${'A long answer. '.repeat(40)}\nSecond line.`;

let sent: SendEmailOptions[] = [];
let sendEmail: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	stubAuthEnv();
	vi.useFakeTimers();
	vi.stubEnv('RESEND_API_KEY', 'configured-resend-key');
	vi.stubEnv('AUTH_EMAIL', 'sender@example.com');
	vi.stubEnv('EMAIL_ASSET_URL', 'https://assets.example.com');
	for (const method of ['warn', 'log', 'error'] as const) {
		vi.spyOn(console, method).mockImplementation(() => {});
	}
	sent = [];
	sendEmail = vi.spyOn(resend, 'sendEmail').mockImplementation((async (
		_ctx: unknown,
		options: SendEmailOptions
	) => {
		sent.push(options);
		return 'email-id';
	}) as never);
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

const pass = async (t: Harness, milliseconds: number) => {
	await vi.advanceTimersByTimeAsync(milliseconds);
	await t.finishInProgressScheduledFunctions();
};

const openTicket = async () => {
	const t = harness();
	const visitor = await createUser(t, { isAnonymous: true });
	const visitorSession = await createSession(t, visitor.id);
	const threadId = await t.run(async (ctx) => {
		const thread = await ctx.runMutation(components.agent.threads.createThread, {
			userId: visitor.id
		});
		await ctx.db.insert('supportThreads', {
			userId: visitor.id,
			threadId: thread._id,
			notificationEmail: 'visitor@answers.test',
			pageUrl: '/en/pricing',
			status: 'open',
			createdAt: Date.now(),
			updatedAt: Date.now()
		});
		return thread._id;
	});
	const admins = new Map<string, Awaited<ReturnType<typeof createUser>>>();
	const answer = async (prompt: string) => {
		const admin = admins.get('admin') ?? (await createUser(t, { role: 'admin' }));
		admins.set('admin', admin);
		const session = await createSession(t, admin.id);
		await t
			.withIdentity({ subject: admin.id, sessionId: session.id })
			.mutation(api.admin.support.mutations.sendAdminReply, { threadId, prompt });
	};
	const read = async () => {
		const readThroughMessageId = await t.run(
			async (ctx) =>
				(
					await ctx.db
						.query('supportThreads')
						.withIndex('by_thread', (q) => q.eq('threadId', threadId))
						.unique()
				)?.lastAdminReplyMessageId
		);
		await t
			.withIdentity({ subject: visitor.id, sessionId: visitorSession.id })
			.mutation(api.support.readState.markThreadRead, {
				threadId,
				readThroughMessageId: readThroughMessageId!
			});
	};
	return { t, answer, read };
};

describe('mail about support answers', () => {
	it('sends the first answer at once and in full', async () => {
		const { t, answer } = await openTicket();

		await answer(LONG_ANSWER);
		await pass(t, 1);

		expect(sent).toMatchObject([{ to: 'visitor@answers.test' }]);
		expect(sent[0]?.text).toContain(LONG_ANSWER);
	});

	it('collects later answers into one mail at the end of the window', async () => {
		const { t, answer } = await openTicket();
		await answer('First answer');
		await pass(t, 1);

		await pass(t, 5 * MINUTE);
		await answer('Second answer');
		await pass(t, 5 * MINUTE);
		await answer('Third answer');
		await pass(t, WINDOW - 11 * MINUTE);
		expect(sent).toHaveLength(1);

		await pass(t, 2 * MINUTE);
		expect(sent).toHaveLength(2);
		expect(sent[1]?.text).toMatch(/Second answer\s+Third answer/);
		expect(sent[1]?.text).not.toContain('First answer');

		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(sent).toHaveLength(2);
	});

	it('puts two answers given in the same moment into the first mail', async () => {
		const { t, answer } = await openTicket();

		await answer('First answer');
		await answer('Second answer');
		await t.finishAllScheduledFunctions(vi.runAllTimers);

		expect(sent).toHaveLength(1);
		expect(sent[0]?.text).toMatch(/First answer\s+Second answer/);
	});

	it('sends nothing about answers the visitor has read', async () => {
		const { t, answer, read } = await openTicket();
		await answer('First answer');
		await pass(t, 1);
		await answer('Second answer');
		await read();
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(sent).toHaveLength(1);

		await answer('Third answer');
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(sent).toHaveLength(2);
		expect(sent[1]?.text).toContain('Third answer');
		expect(sent[1]?.text).not.toContain('Second answer');
	});

	it('mails only the unread answer of a window in which another was read', async () => {
		const { t, answer, read } = await openTicket();
		await answer('First answer');
		await pass(t, 1);
		await pass(t, 5 * MINUTE);
		await answer('Second answer');
		await read();
		await pass(t, 5 * MINUTE);
		await answer('Third answer');

		await pass(t, WINDOW - 11 * MINUTE);
		expect(sent).toHaveLength(1);
		await pass(t, 2 * MINUTE);
		expect(sent).toHaveLength(2);
		expect(sent[1]?.text).toContain('Third answer');
		expect(sent[1]?.text).not.toContain('Second answer');
	});

	it('delivers an answer whose mail failed together with the next one', async () => {
		const { t, answer } = await openTicket();
		sendEmail.mockRejectedValueOnce(new Error('enqueue failed'));
		await answer('First answer');
		await pass(t, 1);
		expect(sent).toEqual([]);

		await answer('Second answer');
		await pass(t, 1);

		expect(sent).toHaveLength(1);
		expect(sent[0]?.text).toMatch(/First answer\s+Second answer/);
	});
});
