// @vitest-environment node
import type { SendEmailOptions } from '@convex-dev/resend';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import de from '@repo/product-config/src/i18n/de.json';
import { api, components } from '../../convex/_generated/api';
import {
	PASSWORD,
	SITE_URL,
	createSession,
	createUser,
	harness,
	stubAuthEnv,
	type Harness
} from '../account/lifecycle.fixtures';
import { resend } from './resend';

let sent: SendEmailOptions[] = [];

beforeEach(() => {
	stubAuthEnv();
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	vi.stubEnv('RESEND_API_KEY', 'configured-resend-key');
	vi.stubEnv('AUTH_EMAIL', 'sender@example.com');
	vi.stubEnv('EMAIL_ASSET_URL', 'https://assets.example.com');
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'log').mockImplementation(() => {});
	sent = [];
	vi.spyOn(resend, 'sendEmail').mockImplementation((async (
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

const answerTicket = async (
	t: Harness,
	ticket: { userId: string; notificationEmail: string; pageUrl?: string }
) => {
	const admin = await createUser(t, { role: 'admin' });
	const session = await createSession(t, admin.id);
	const threadId = await t.run(async (ctx) => {
		const thread = await ctx.runMutation(components.agent.threads.createThread, {
			userId: ticket.userId
		});
		await ctx.db.insert('supportThreads', {
			...ticket,
			threadId: thread._id,
			status: 'open',
			createdAt: Date.now(),
			updatedAt: Date.now()
		});
		return thread._id;
	});
	await t
		.withIdentity({ subject: admin.id, sessionId: session.id })
		.mutation(api.admin.support.mutations.sendAdminReply, { threadId, prompt: 'Hello' });
	await t.finishAllScheduledFunctions(vi.runAllTimers);
};

const setLocale = (t: Harness, userId: string, locale: string) =>
	t.mutation(components.betterAuth.adapter.updateOne, {
		input: {
			model: 'user',
			where: [{ field: '_id', operator: 'eq', value: userId }],
			update: { locale }
		}
	});

describe('language of a mail', () => {
	it('confirms a sign-up in the language the sign-up names', async () => {
		const t = harness();

		const response = await t.fetch('/api/auth/sign-up/email', {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: SITE_URL },
			body: JSON.stringify({
				name: 'Ada',
				email: 'ada@language.test',
				password: PASSWORD,
				locale: 'de'
			})
		});
		await t.finishAllScheduledFunctions(vi.runAllTimers);

		expect(response.status).toBe(200);
		expect(sent).toMatchObject([{ to: 'ada@language.test', subject: de.email.subject.verify }]);
	});

	it('answers a visitor in the language of the conversation', async () => {
		const t = harness();
		const visitor = await createUser(t, { isAnonymous: true });

		await answerTicket(t, {
			userId: visitor.id,
			notificationEmail: 'visitor@language.test',
			pageUrl: '/de/pricing'
		});

		expect(sent).toMatchObject([
			{ to: 'visitor@language.test', subject: de.email.subject.support_reply }
		]);
		expect(sent[0]?.text).toContain(de.email.admin_reply.button);
	});

	it('answers a member in the account language when the conversation names none', async () => {
		const t = harness();
		const member = await createUser(t);
		await setLocale(t, member.id, 'de');

		await answerTicket(t, { userId: member.id, notificationEmail: member.email });

		expect(sent).toMatchObject([{ to: member.email, subject: de.email.subject.support_reply }]);
	});
});
