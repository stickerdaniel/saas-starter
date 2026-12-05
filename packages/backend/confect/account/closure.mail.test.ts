// @vitest-environment node
import type * as BetterAuthUtils from '@convex-dev/better-auth/utils';
import type { SendEmailOptions } from '@convex-dev/resend';
import type { FunctionReference } from 'convex/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components, internal } from '../../convex/_generated/api';
import { syncAdminPreferences } from '../admin/notificationPreferences/helpers';
import { resend } from '../emails/resend';
import {
	HOUR,
	PASSWORD,
	SITE_URL,
	closeAccount,
	createSession,
	createUser,
	harness,
	rawInsert,
	rawRows,
	stubAuthEnv,
	type Harness
} from './lifecycle.fixtures';

const beforeCommit = vi.hoisted(() => ({ run: undefined as undefined | (() => Promise<void>) }));

vi.mock('@convex-dev/better-auth/utils', async (importOriginal) => {
	const actual = await importOriginal<typeof BetterAuthUtils>();
	return {
		...actual,
		requireRunMutationCtx: (ctx: Parameters<typeof actual.requireRunMutationCtx>[0]) => {
			const mutationCtx = actual.requireRunMutationCtx(ctx);
			return {
				...mutationCtx,
				runMutation: (async (
					reference: FunctionReference<'mutation', 'internal'>,
					args?: Record<string, unknown>
				) => {
					const run = beforeCommit.run;
					beforeCommit.run = undefined;
					await run?.();
					return await mutationCtx.runMutation(reference, args);
				}) as typeof mutationCtx.runMutation
			};
		}
	};
});

let sent: SendEmailOptions[] = [];

beforeEach(() => {
	stubAuthEnv();
	vi.stubEnv('RESEND_API_KEY', 'configured-resend-key');
	vi.stubEnv('AUTH_EMAIL', 'sender@example.com');
	vi.stubEnv('EMAIL_ASSET_URL', 'https://assets.example.com');
	vi.spyOn(console, 'error').mockImplementation(() => {});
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
	beforeCommit.run = undefined;
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

const post = (body: unknown) => ({
	method: 'POST',
	headers: { 'content-type': 'application/json', origin: SITE_URL },
	body: JSON.stringify(body)
});

const answer = async (response: Response) => ({
	status: response.status,
	body: (await response.json().catch(() => null)) as unknown
});

const resetToken = async (t: Harness, userId: string) => {
	const token = crypto.randomUUID();
	const now = Date.now();
	await rawInsert(t, 'verification', {
		identifier: `reset-password:${token}`,
		value: userId,
		expiresAt: now + HOUR,
		createdAt: now,
		updatedAt: now
	});
	return token;
};

const verificationRows = async (t: Harness, userId: string) =>
	await rawRows(t, 'verification', 'value', userId);

describe('password reset of a closed account', () => {
	it('answers a reset request as for an unknown address and issues nothing', async () => {
		const t = harness();
		const user = await createUser(t, { password: PASSWORD });
		await closeAccount(t, user.id);

		const closed = await answer(
			await t.fetch('/api/auth/request-password-reset', post({ email: user.email }))
		);
		const unknown = await answer(
			await t.fetch('/api/auth/request-password-reset', post({ email: 'nobody@closure.test' }))
		);
		expect(closed).toEqual(unknown);
		expect(closed.status).toBe(200);

		await t.action(internal.auth.issuePasswordReset, { email: user.email.toUpperCase() });
		expect(await verificationRows(t, user.id)).toEqual([]);
		expect(sent).toEqual([]);
	});

	it('enqueues no reset mail whose send runs after the closure', async () => {
		const t = harness();
		const user = await createUser(t, { password: PASSWORD });
		const send = () =>
			t.mutation(internal.emails.send.sendResetPasswordEmail, {
				email: user.email,
				resetUrl: `${SITE_URL}/reset`,
				userId: user.id
			});
		await send();
		expect(sent).toHaveLength(1);
		await closeAccount(t, user.id);
		await send();
		expect(sent).toHaveLength(1);
	});

	it.each([
		{ credential: true, closesAfterLookup: false },
		{ credential: false, closesAfterLookup: false },
		{ credential: true, closesAfterLookup: true }
	])(
		'answers a reset link with INVALID_TOKEN and changes nothing (%o)',
		async ({ credential, closesAfterLookup }) => {
			const t = harness();
			const user = await createUser(t, credential ? { password: PASSWORD } : {});
			await createSession(t, user.id);
			const token = await resetToken(t, user.id);
			if (closesAfterLookup) beforeCommit.run = async () => void (await closeAccount(t, user.id));
			else await closeAccount(t, user.id);
			const accounts = await rawRows(t, 'account', 'userId', user.id);
			const verifications = await verificationRows(t, user.id);
			const sessions = await rawRows(t, 'session', 'userId', user.id);

			const response = await t.fetch(
				'/api/auth/reset-password',
				post({ token, newPassword: 'Replaced-Correct-Horse-9' })
			);

			const seen = await answer(response);
			(await import('node:fs')).appendFileSync(
				'/tmp/p3.log',
				JSON.stringify({
					credential,
					closesAfterLookup,
					seen,
					accountsBefore: accounts.length,
					after: (await rawRows(t, 'account', 'userId', user.id)).length,
					v: (await verificationRows(t, user.id)).length
				}) + '\n'
			);
			expect(seen).toEqual({
				status: 400,
				body: expect.objectContaining({ code: 'INVALID_TOKEN' })
			});
			expect(await rawRows(t, 'account', 'userId', user.id)).toEqual(accounts);
			expect(await verificationRows(t, user.id)).toEqual(verifications);
			expect(await rawRows(t, 'session', 'userId', user.id)).toEqual(sessions);
		}
	);

	it('keeps an open account’s reset link working', async () => {
		const t = harness();
		const user = await createUser(t, { password: PASSWORD });
		const token = await resetToken(t, user.id);
		const response = await t.fetch(
			'/api/auth/reset-password',
			post({ token, newPassword: 'Replaced-Correct-Horse-9' })
		);
		expect(await answer(response)).toEqual({ status: 200, body: { status: true } });
	});
});

describe('account mail to a closed account', () => {
	it('enqueues no verification mail whose send runs after the closure', async () => {
		const t = harness();
		const user = await createUser(t, { emailVerified: false });
		const send = () =>
			t.mutation(internal.emails.send.sendVerificationEmail, {
				email: user.email,
				verificationUrl: `${SITE_URL}/verify`,
				userId: user.id
			});
		await send();
		expect(sent).toHaveLength(1);
		await closeAccount(t, user.id);
		await send();
		expect(sent).toHaveLength(1);
	});

	it('enqueues a verification mail for a caller from an earlier deploy without userId', async () => {
		const t = harness();
		const user = await createUser(t, { emailVerified: false });
		await t.mutation(internal.emails.send.sendVerificationEmail, {
			email: user.email,
			verificationUrl: `${SITE_URL}/verify`
		});
		expect(sent.map((mail) => mail.to)).toEqual([user.email]);
	});

	it.each([{ closed: false }, { closed: true }])(
		'stores an admin reply and mails it only to an open account (%o)',
		async ({ closed }) => {
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
			const t = harness();
			const user = await createUser(t);
			const admin = await createUser(t, { role: 'admin' });
			const adminSession = await createSession(t, admin.id);
			const threadId = await t.run(async (ctx) => {
				const thread = await ctx.runMutation(components.agent.threads.createThread, {
					userId: user.id
				});
				await ctx.db.insert('supportThreads', {
					threadId: thread._id,
					userId: user.id,
					status: 'open',
					notificationEmail: user.email,
					createdAt: Date.now(),
					updatedAt: Date.now()
				});
				return thread._id;
			});
			if (closed) await closeAccount(t, user.id);

			await t
				.withIdentity({ subject: admin.id, sessionId: adminSession.id })
				.mutation(api.admin.support.mutations.sendAdminReply, { threadId, prompt: 'Fixed' });
			await t.finishAllScheduledFunctions(vi.runAllTimers);

			const [thread] = await t.run((ctx) => ctx.db.query('supportThreads').take(10));
			expect(thread?.lastAdminReplyMessageId).toEqual(expect.any(String));
			expect(sent.map((mail) => mail.to)).toEqual(closed ? [] : [user.email]);
		}
	);

	it('sends nothing and creates no user for a sign-up with a closed account’s address', async () => {
		const t = harness();
		const user = await createUser(t, { password: PASSWORD });
		await closeAccount(t, user.id);
		const response = await t.fetch(
			'/api/auth/sign-up/email',
			post({ email: user.email, password: 'Another-Correct-Horse-9', name: 'Eve' })
		);
		expect(response.status).toBeLessThan(500);
		expect(await rawRows(t, 'user', 'email', user.email)).toHaveLength(1);
		expect(sent).toEqual([]);
	});
});

describe('operations mail to a closed admin', () => {
	const preference = (t: Harness, userId: string) =>
		t.run(async (ctx) =>
			ctx.db
				.query('adminNotificationPreferences')
				.withIndex('by_user', (q) => q.eq('userId', userId))
				.first()
		);

	it.each([{ closed: false }, { closed: true }])(
		'activates preferences on promotion only for an open account (%o)',
		async ({ closed }) => {
			const t = harness();
			const actor = await createUser(t, { role: 'admin' });
			const actorSession = await createSession(t, actor.id);
			const user = await createUser(t);
			if (closed) await closeAccount(t, user.id);

			await t
				.withIdentity({ subject: actor.id, sessionId: actorSession.id })
				.mutation(api.admin.mutations.setUserRole, { userId: user.id, role: 'admin' });

			expect((await preference(t, user.id))?.isAdminUser ?? false).toBe(!closed);
		}
	);

	it('deactivates an active preference when a sync finds the admin closed', async () => {
		const t = harness();
		const admin = await createUser(t, { role: 'admin' });
		await t.run((ctx) => syncAdminPreferences(ctx, { userId: admin.id, email: admin.email }));
		expect((await preference(t, admin.id))?.isAdminUser).toBe(true);
		await closeAccount(t, admin.id);

		await t.run((ctx) => syncAdminPreferences(ctx, { userId: admin.id, email: admin.email }));

		expect((await preference(t, admin.id))?.isAdminUser).toBe(false);
	});

	it('still sends a notification selected before the closure (O-8)', async () => {
		const t = harness();
		const admin = await createUser(t, { role: 'admin' });
		await closeAccount(t, admin.id);
		expect(
			await t.mutation(internal.emails.send.sendNewTicketAdminNotification, {
				email: admin.email,
				isReopen: false,
				isBareHandoff: false,
				userName: 'Ada',
				messages: [],
				threadId: 'thread'
			})
		).toBe(true);
		expect(sent.map((mail) => mail.to)).toEqual([admin.email]);
	});
});
