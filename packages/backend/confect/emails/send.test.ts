import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Helpers from './helpers';

const { sendEmail, getEmailDeliveryConfiguration, assertResendApiKey } = vi.hoisted(() => {
	const getConfiguration = vi.fn();
	return {
		sendEmail: vi.fn(),
		getEmailDeliveryConfiguration: getConfiguration,
		assertResendApiKey: vi.fn((configuration = getConfiguration()) => {
			if (configuration.state !== 'ready') {
				const error = new Error(`[capability] email is ${configuration.state}`);
				error.name = 'CapabilityConfigurationError';
				throw error;
			}
			return configuration.value;
		})
	};
});

vi.mock('./resend', () => ({
	resend: { sendEmail },
	getEmailDeliveryConfiguration,
	assertResendApiKey
}));

vi.mock('./templates', () => ({
	renderVerificationEmail: vi.fn(() => ({ html: 'html', text: 'text' })),
	renderPasswordResetEmail: vi.fn(() => ({ html: 'html', text: 'text' })),
	renderAdminReplyNotificationEmail: vi.fn(() => ({ html: 'html', text: 'text' })),
	renderNewTicketAdminNotificationEmail: vi.fn(() => ({ html: 'html', text: 'text' })),
	renderNewUserSignupNotificationEmail: vi.fn(() => ({ html: 'html', text: 'text' }))
}));

vi.mock('./helpers', async (importOriginal) => ({
	...(await importOriginal<typeof Helpers>()),
	buildSupportDeepLink: vi.fn(() => 'https://app.example.com/support')
}));

vi.mock('../credentialAccounts', () => ({ hasUsablePassword: vi.fn(() => true) }));

vi.mock('../support/notificationPreferences', () => ({
	shouldSendNotification: vi.fn(() => true)
}));

vi.mock('../env', () => ({ requireEnv: vi.fn(() => 'https://app.example.com') }));

vi.mock('../i18n/translations', () => ({
	t: vi.fn(() => 'subject'),
	getValidLocale: vi.fn(() => 'en')
}));

vi.mock('../../convex/_generated/api', () => ({
	components: {
		betterAuth: { adapter: { findOne: 'components.betterAuth.adapter.findOne' } }
	},
	internal: {
		admin: {
			founderWelcome: {
				queries: {
					getFounderWelcomeConfigInternal:
						'internal.admin.founderWelcome.queries.getFounderWelcomeConfigInternal'
				}
			},
			notificationPreferences: {
				queries: {
					getRecipientsForNotificationType:
						'internal.admin.notificationPreferences.queries.getRecipientsForNotificationType'
				}
			}
		}
	}
}));

import { shouldSendNotification } from '../support/notificationPreferences';
import { hasUsablePassword } from '../credentialAccounts';
import { renderPasswordResetEmail } from './templates';
import { passwordLinkPurpose } from '../utils/passwordLinkPurpose';
import {
	sendAdminReplyNotification,
	sendFounderWelcomeEmail,
	sendNewTicketAdminNotification,
	sendNewUserSignupNotification,
	sendResetPasswordEmail,
	sendVerificationEmail
} from '../../convex/emails/send';

type RegisteredMutation = {
	_handler: (ctx: unknown, args: Record<string, unknown>) => Promise<unknown>;
};

const shouldSendNotificationMock = shouldSendNotification as unknown as ReturnType<typeof vi.fn>;

const immediateSendCases = [
	[
		'sendVerificationEmail',
		sendVerificationEmail,
		{
			email: 'user@example.com',
			verificationUrl: 'https://app.example.com/verify',
			userId: 'user_1'
		}
	],
	[
		'sendResetPasswordEmail',
		sendResetPasswordEmail,
		{
			email: 'user@example.com',
			resetUrl: 'https://app.example.com/reset',
			userId: 'user_1'
		}
	],
	[
		'sendAdminReplyNotification',
		sendAdminReplyNotification,
		{
			supportThreadId: 'support_thread_1',
			email: 'user@example.com',
			adminName: 'Admin',
			messagePreview: 'Reply',
			threadId: 'thread_1'
		}
	],
	[
		'sendNewTicketAdminNotification',
		sendNewTicketAdminNotification,
		{
			email: 'admin@example.com',
			isReopen: false,
			isBareHandoff: false,
			userName: 'User',
			messages: [],
			threadId: 'thread_1'
		}
	],
	[
		'sendNewUserSignupNotification',
		sendNewUserSignupNotification,
		{
			userEmail: 'user@example.com',
			signupMethod: 'Email',
			signupTime: 'now'
		}
	]
] as const;

function readyEmailConfiguration() {
	return {
		state: 'ready' as const,
		value: {
			apiKey: 'configured',
			sender: 'sender@example.com',
			assetUrl: 'https://assets.example.com'
		}
	};
}

describe('email send provider preflights', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		getEmailDeliveryConfiguration.mockReturnValue(readyEmailConfiguration());
		shouldSendNotificationMock.mockReturnValue(true);
		sendEmail.mockResolvedValue('email_1');
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it.each(immediateSendCases)(
		'%s does not query, render, count, or enqueue when email is misconfigured',
		async (name, mutation, args) => {
			getEmailDeliveryConfiguration.mockReturnValue({
				state: 'misconfigured',
				issue: 'sentinel'
			});
			const runQuery = vi.fn();
			const ctx = { runQuery, db: { get: vi.fn(), patch: vi.fn() } };
			const invocation = (mutation as unknown as RegisteredMutation)._handler(ctx, args);

			if (name === 'sendVerificationEmail' || name === 'sendResetPasswordEmail') {
				await expect(invocation).rejects.toThrow('[capability] email is misconfigured');
			} else {
				expect(await invocation).toBe(mutation === sendNewTicketAdminNotification ? false : null);
			}
			expect(runQuery).not.toHaveBeenCalled();
			expect(ctx.db.patch).not.toHaveBeenCalled();
			expect(sendEmail).not.toHaveBeenCalled();
		}
	);

	it.each(['disabled', 'misconfigured'] as const)(
		'marks a scheduled founder welcome terminal when email is %s',
		async (state) => {
			getEmailDeliveryConfiguration.mockReturnValue(
				state === 'disabled' ? { state } : { state, issue: 'missing' }
			);
			const patch = vi.fn().mockResolvedValue(undefined);
			const runQuery = vi.fn();
			const ctx = {
				db: {
					get: vi.fn().mockResolvedValue({
						status: 'scheduled',
						userId: 'user_1',
						signupEmail: 'user@example.com'
					}),
					patch
				},
				runQuery
			};

			expect(
				await (sendFounderWelcomeEmail as unknown as RegisteredMutation)._handler(ctx, {
					founderWelcomeId: 'welcome_1'
				})
			).toBeNull();
			expect(patch).toHaveBeenCalledWith('founderWelcomeEmails', 'welcome_1', {
				status: 'skipped',
				skippedReason: 'email_unavailable'
			});
			expect(runQuery).not.toHaveBeenCalled();
			expect(sendEmail).not.toHaveBeenCalled();
		}
	);

	it('marks a scheduled founder welcome terminal while the feature is off', async () => {
		const patch = vi.fn().mockResolvedValue(undefined);
		const ctx = {
			db: {
				get: vi.fn().mockResolvedValue({
					status: 'scheduled',
					userId: 'user_1',
					signupEmail: 'user@example.com'
				}),
				patch
			},
			runQuery: vi.fn().mockResolvedValue({ enabled: false })
		};

		await (sendFounderWelcomeEmail as unknown as RegisteredMutation)._handler(ctx, {
			founderWelcomeId: 'welcome_1'
		});

		expect(patch).toHaveBeenCalledWith('founderWelcomeEmails', 'welcome_1', {
			status: 'skipped',
			skippedReason: 'feature_disabled'
		});
		expect(sendEmail).not.toHaveBeenCalled();
	});

	it('keeps notifying the other signup recipients after one enqueue fails', async () => {
		sendEmail.mockRejectedValueOnce(new Error('component down')).mockResolvedValueOnce('email_2');
		const runQuery = vi.fn(async (ref: string) =>
			ref === 'components.betterAuth.adapter.findOne'
				? { locale: 'en' }
				: ['first@example.com', 'second@example.com']
		);

		await (sendNewUserSignupNotification as unknown as RegisteredMutation)._handler(
			{ runQuery, db: {} },
			{ userEmail: 'user@example.com', signupMethod: 'Email', signupTime: 'now' }
		);

		expect(sendEmail).toHaveBeenCalledTimes(2);
		expect(sendEmail).toHaveBeenLastCalledWith(
			expect.anything(),
			expect.objectContaining({ to: 'second@example.com' })
		);
	});

	it('sends the founder welcome as text and HTML and records the email it enqueued', async () => {
		const patch = vi.fn().mockResolvedValue(undefined);
		const runQuery = vi.fn(async (ref: string) =>
			ref === 'components.betterAuth.adapter.findOne'
				? { email: 'ada@example.com', name: 'Ada Lovelace', emailVerified: true }
				: {
						enabled: true,
						name: 'Sam',
						title: 'Founder',
						replyTo: 'sam@example.com',
						subject: 'Welcome, {{userFirstName}}',
						body: 'Hi {{userFirstName}},\n\nOpen [your dashboard](https://app.example.com) **today**.'
					}
		);
		const ctx = {
			db: {
				get: vi.fn().mockResolvedValue({
					status: 'scheduled',
					userId: 'user_1',
					signupEmail: 'ada@example.com'
				}),
				patch,
				// No personal email suppression for the recipient
				query: vi.fn(() => ({ withIndex: () => ({ unique: async () => null }) }))
			},
			runQuery
		};

		await (sendFounderWelcomeEmail as unknown as RegisteredMutation)._handler(ctx, {
			founderWelcomeId: 'welcome_1'
		});

		expect(sendEmail).toHaveBeenCalledWith(
			ctx,
			expect.objectContaining({
				to: 'ada@example.com',
				subject: 'Welcome, Ada',
				text: 'Hi Ada,\n\nOpen your dashboard <https://app.example.com> today.',
				html: expect.stringContaining(
					'<p>Open <a href="https://app.example.com">your dashboard</a> <strong>today</strong>.</p>'
				)
			})
		);
		expect(patch).toHaveBeenCalledWith('founderWelcomeEmails', 'welcome_1', {
			status: 'sent',
			sentAt: expect.any(Number),
			emailId: 'email_1',
			subject: 'Welcome, Ada'
		});
	});

	it('rechecks the admin reply cooldown before enqueueing', async () => {
		shouldSendNotificationMock.mockReturnValue(false);
		const patch = vi.fn();
		const runQuery = vi.fn();
		const ctx = {
			db: {
				get: vi.fn().mockResolvedValue({ notificationSentAt: Date.now() }),
				patch
			},
			runQuery
		};

		expect(
			await (sendAdminReplyNotification as unknown as RegisteredMutation)._handler(ctx, {
				supportThreadId: 'support_thread_1',
				email: 'user@example.com',
				adminName: 'Admin',
				messagePreview: 'Reply',
				threadId: 'thread_1'
			})
		).toBeNull();
		expect(sendEmail).not.toHaveBeenCalled();
		expect(patch).not.toHaveBeenCalled();
		expect(runQuery).not.toHaveBeenCalled();
	});

	it('writes the admin reply cooldown only after the component enqueue returns', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-09-09T00:00:00.000Z'));
		const patch = vi.fn().mockResolvedValue(undefined);
		const ctx = {
			db: {
				get: vi.fn().mockResolvedValue({ notificationSentAt: undefined }),
				patch
			},
			runQuery: vi.fn().mockResolvedValue({ locale: 'en' })
		};

		expect(
			await (sendAdminReplyNotification as unknown as RegisteredMutation)._handler(ctx, {
				supportThreadId: 'support_thread_1',
				email: 'user@example.com',
				adminName: 'Admin',
				messagePreview: 'Reply',
				threadId: 'thread_1'
			})
		).toBeNull();
		expect(sendEmail).toHaveBeenCalledTimes(1);
		expect(patch).toHaveBeenCalledWith('supportThreads', 'support_thread_1', {
			notificationSentAt: Date.now()
		});
		expect(sendEmail.mock.invocationCallOrder[0]).toBeLessThan(patch.mock.invocationCallOrder[0]);
		vi.useRealTimers();
	});

	it('does not write the admin reply cooldown when the component enqueue fails', async () => {
		sendEmail.mockRejectedValueOnce(new Error('enqueue failed'));
		const patch = vi.fn();
		const ctx = {
			db: {
				get: vi.fn().mockResolvedValue({ notificationSentAt: undefined }),
				patch
			},
			runQuery: vi.fn().mockResolvedValue({ locale: 'en' })
		};

		await expect(
			(sendAdminReplyNotification as unknown as RegisteredMutation)._handler(ctx, {
				supportThreadId: 'support_thread_1',
				email: 'user@example.com',
				adminName: 'Admin',
				messagePreview: 'Reply',
				threadId: 'thread_1'
			})
		).rejects.toThrow('enqueue failed');
		expect(patch).not.toHaveBeenCalled();
	});

	it('lets only the successful admin reply enqueue consume the cooldown', async () => {
		shouldSendNotificationMock.mockImplementation(
			(email: string | undefined, sentAt: number | undefined) => Boolean(email) && !sentAt
		);
		const supportThread: Record<string, unknown> = { notificationSentAt: undefined };
		const patch = vi.fn(async (_table: string, _id: string, update: Record<string, unknown>) => {
			Object.assign(supportThread, update);
		});
		const ctx = {
			db: {
				get: vi.fn().mockResolvedValue(supportThread),
				patch
			},
			runQuery: vi.fn().mockResolvedValue({ locale: 'en' })
		};
		const args = {
			supportThreadId: 'support_thread_1',
			email: 'user@example.com',
			adminName: 'Admin',
			messagePreview: 'Reply',
			threadId: 'thread_1'
		};

		await (sendAdminReplyNotification as unknown as RegisteredMutation)._handler(ctx, args);
		await (sendAdminReplyNotification as unknown as RegisteredMutation)._handler(ctx, args);

		expect(sendEmail).toHaveBeenCalledTimes(1);
		expect(patch).toHaveBeenCalledTimes(1);
	});

	it('skips E2E test recipients of new ticket notifications and sends to real ones', async () => {
		const ctx = { runQuery: vi.fn().mockResolvedValue({ locale: 'en' }) };
		const args = {
			isReopen: false,
			isBareHandoff: false,
			userName: 'User',
			messages: [],
			threadId: 'thread_1'
		};
		const handler = (sendNewTicketAdminNotification as unknown as RegisteredMutation)._handler;

		expect(await handler(ctx, { ...args, email: 'admin@e2e.example.com' })).toBe(false);
		expect(sendEmail).not.toHaveBeenCalled();
		expect(ctx.runQuery).not.toHaveBeenCalled();

		expect(await handler(ctx, { ...args, email: 'admin@example.com' })).toBe(true);
		expect(sendEmail).toHaveBeenCalledTimes(1);
		expect(sendEmail).toHaveBeenCalledWith(
			ctx,
			expect.objectContaining({ to: 'admin@example.com' })
		);
	});
});

describe('sendResetPasswordEmail link', () => {
	// The shape Better Auth puts in the mail (`requestPasswordReset` in
	// better-auth/dist/api/routes/password.mjs).
	const resetUrl = `https://app.example.com/api/auth/reset-password/tok?callbackURL=${encodeURIComponent('/de/reset-password?redirectTo=%2Fde%2Fapp')}`;

	beforeEach(() => {
		vi.clearAllMocks();
		getEmailDeliveryConfiguration.mockReturnValue(readyEmailConfiguration());
		sendEmail.mockResolvedValue('email_1');
	});

	it.each([
		[true, 'reset'],
		[false, 'set']
	] as const)('words the page for hasPassword=%s as %s', async (hasPassword, expected) => {
		vi.mocked(hasUsablePassword).mockResolvedValueOnce(hasPassword);
		const ctx = {
			runQuery: vi.fn().mockResolvedValue({ email: 'user@example.com', locale: 'de' })
		};

		await (sendResetPasswordEmail as unknown as RegisteredMutation)._handler(ctx, {
			email: 'user@example.com',
			resetUrl,
			userId: 'user_1'
		});

		const link = vi.mocked(renderPasswordResetEmail).mock.calls[0][0];
		const callback = new URL(
			new URL(link).searchParams.get('callbackURL')!,
			'https://app.example.com'
		);
		expect(passwordLinkPurpose(callback.searchParams)).toBe(expected);
		expect(callback.searchParams.get('redirectTo')).toBe('/de/app');
	});
});
