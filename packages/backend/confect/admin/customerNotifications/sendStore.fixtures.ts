import { vi } from 'vitest';
import type { EmailId, SendEmailOptions } from '@convex-dev/resend';
import { resend } from '../../emails/resend';
import { createJourneyStore } from '../journey/journeyStore.fixtures';
import * as aiChat from '../../../convex/admin/journey/sources/aiChat';
import * as community from '../../../convex/admin/journey/sources/community';
import * as support from '../../../convex/admin/journey/sources/support';
import { getJourneyRecipients } from '../../../convex/admin/notificationPreferences/queries';
import type { FailedPayment, Payment, PlanEnd } from './billing';
import { cancellationEpisode, lostEpisode, newCustomerEpisode } from './ledger';
import {
	enqueueRecipient,
	sendCancellation,
	sendLostCustomer,
	sendNewCustomer
} from '../../../convex/admin/customerNotifications/send';

/**
 * A seeded deployment for the customer email senders: the in-memory store with
 * every function the send path reaches, ledger rows as admission writes them,
 * and a Resend component double.
 *
 * The double writes what `@convex-dev/resend` 0.2.8 `lib.sendEmail` writes,
 * in the same order and inside the caller's transaction: one `content` record
 * per body (the UTF-8 bytes and a MIME type), then the `emails` row, whose id
 * it returns. It skips the batch worker the real mutation schedules.
 */

type Registered = { _handler: (ctx: never, args: never) => Promise<unknown> };
const asRegistered = (fn: unknown) => fn as Registered;

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const CUSTOMER = 'user_ada';
/** Tue, Oct 6, 09:12 UTC. */
export const SIGNUP = Date.UTC(2026, 9, 6, 9, 12);
/** Thu, Oct 8, 14:30 UTC: 2 d 5 h 18 min after signup. */
export const PAID = Date.UTC(2026, 9, 8, 14, 30);
export const PAYMENT: Payment = {
	invoiceAt: PAID,
	total: 10,
	currency: 'usd',
	planId: 'pro',
	interval: 'month'
};

const SEND = 'admin/customerNotifications/send:sendNewCustomer';
const SEND_CANCELLATION = 'admin/customerNotifications/send:sendCancellation';
const SEND_LOST = 'admin/customerNotifications/send:sendLostCustomer';
export const ENQUEUE = 'admin/customerNotifications/send:enqueueRecipient';
const DISCOVERY = 'admin/notificationPreferences/queries:getJourneyRecipients';

export type Admin = { id: string; email: string; locale?: string };

export function setupSend(
	options: {
		admins?: Admin[];
		customer?: { name?: string; email?: string };
		functions?: Record<string, Registered>;
	} = {}
) {
	const admins = options.admins ?? [{ id: 'admin_en', email: 'owner@example.com' }];
	const customer = options.customer ?? { name: 'Ada Lovelace', email: 'ada@example.com' };
	const store = createJourneyStore({
		users: [
			{ _id: CUSTOMER, ...customer },
			...admins.map(({ id, email, locale }) => ({ _id: id, email, locale }))
		],
		functions: {
			'admin/journey/sources/aiChat:read': asRegistered(aiChat.read),
			'admin/journey/sources/community:read': asRegistered(community.read),
			'admin/journey/sources/support:read': asRegistered(support.read),
			[DISCOVERY]: asRegistered(getJourneyRecipients),
			[ENQUEUE]: asRegistered(enqueueRecipient),
			[SEND]: asRegistered(sendNewCustomer),
			[SEND_CANCELLATION]: asRegistered(sendCancellation),
			[SEND_LOST]: asRegistered(sendLostCustomer),
			...options.functions
		}
	});
	let preferences = 0;
	for (const admin of admins) {
		preference(admin.email, { userId: admin.id });
	}

	/** One preference row, created after the ones before it. */
	function preference(
		email: string,
		overrides: Record<string, string | boolean | number | undefined> = {}
	) {
		const now = SIGNUP + preferences++;
		return store.insert(
			'adminNotificationPreferences',
			{
				email,
				isAdminUser: true,
				notifyNewSupportTickets: true,
				notifyUserReplies: true,
				notifyNewSignups: true,
				notifyNewCustomers: true,
				notifyCancellations: true,
				createdAt: now,
				updatedAt: now,
				...overrides
			},
			now
		);
	}

	/**
	 * The row admission writes for the customer's first payment, or for the first
	 * one after an earlier plan that ended at `previousEndedAt`.
	 */
	function ledgerRow(
		options: {
			postPaymentMs?: number;
			signupAt?: number;
			payment?: Partial<Payment>;
			previousEndedAt?: number;
			currentPlanId?: string;
		} = {}
	) {
		const { postPaymentMs = 0, signupAt = SIGNUP, previousEndedAt } = options;
		const firstPayment = { ...PAYMENT, ...options.payment };
		const { episodeKey, request, sendAt } = newCustomerEpisode(
			{
				userId: CUSTOMER,
				signupAt,
				firstPayment,
				...(previousEndedAt !== undefined && {
					returned: { startedAt: firstPayment.invoiceAt, previousEndedAt }
				}),
				now: firstPayment.invoiceAt
			},
			{ postPaymentMs }
		);
		return store.insert('customerNotifications', {
			userId: CUSTOMER,
			kind: 'new_customer',
			episodeKey,
			status: 'scheduled',
			billing: {
				firstPayment,
				current: { planId: options.currentPlanId ?? firstPayment.planId, interval: 'month' },
				...(previousEndedAt !== undefined && { previousEndedAt })
			},
			request,
			observedAt: firstPayment.invoiceAt,
			sendAt
		});
	}

	/**
	 * The row admission writes for a cancellation at `canceledAt`, measured
	 * from the first payment. `accessUntil: null` leaves the access end out;
	 * `lookbackMs` admits it under another lookback than the current policy.
	 */
	function cancellationRow(options: {
		canceledAt: number;
		accessUntil?: number | null;
		signupAt?: number;
		payment?: Partial<Payment>;
		lookbackMs?: number;
	}) {
		const { canceledAt, signupAt = SIGNUP, lookbackMs } = options;
		const anchor = { ...PAYMENT, ...options.payment };
		const accessUntil =
			options.accessUntil === undefined ? canceledAt + 19 * DAY : options.accessUntil;
		const { episodeKey, request, sendAt } = cancellationEpisode(
			{ userId: CUSTOMER, signupAt, anchor, canceledAt, now: canceledAt },
			lookbackMs === undefined ? undefined : { lookbackMs }
		);
		return store.insert('customerNotifications', {
			userId: CUSTOMER,
			kind: 'cancellation',
			episodeKey,
			status: 'scheduled',
			billing: {
				firstPayment: anchor,
				current: {
					planId: anchor.planId,
					interval: 'month',
					...(accessUntil === null ? {} : { scheduledCancellation: { canceledAt, accessUntil } })
				}
			},
			request,
			observedAt: canceledAt,
			sendAt
		});
	}

	/** The row admission writes for a plan that ended without a cancellation email. */
	function lostRow(
		planEnd: Omit<PlanEnd, 'planId'>,
		options: { signupAt?: number; failedPayments?: FailedPayment[] } = {}
	) {
		const { signupAt = SIGNUP, failedPayments } = options;
		const { endedAt } = planEnd;
		return store.insert('customerNotifications', {
			userId: CUSTOMER,
			kind: 'lost',
			status: 'scheduled',
			billing: {
				firstPayment: PAYMENT,
				current: null,
				planEnd: { planId: PAYMENT.planId, ...planEnd },
				...(failedPayments && { failedPayments })
			},
			observedAt: endedAt,
			...lostEpisode({
				userId: CUSTOMER,
				signupAt,
				anchor: PAYMENT,
				startedAt: PAID,
				endedAt,
				now: endedAt
			})
		});
	}

	let threads = 0;
	const seed = {
		captureAll(at = SIGNUP - DAY) {
			for (const source of ['aiChat', 'community', 'support']) {
				store.insert('journeyCaptureStarts', { source, startedAt: at });
			}
		},
		receipt(at: number) {
			store.insert('aiChatMessageReceipts', { userId: CUSTOMER }, at);
		},
		message(at: number, body = 'hello') {
			store.insert('messages', { userId: CUSTOMER, body, quotaSettledAt: at }, at);
		},
		contact(at: number, text = 'help', updatedAt = at) {
			store.insert(
				'supportThreads',
				{
					threadId: `thread_${threads++}`,
					userId: CUSTOMER,
					status: 'open',
					createdAt: at,
					updatedAt,
					firstUserMessageAt: at,
					title: text,
					lastMessage: text,
					searchText: text
				},
				at
			);
		}
	};

	/** Run the scheduled send for a ledger row as its own transaction. */
	const send = (notificationId: string) =>
		store.mutate(asRegistered(sendNewCustomer), { notificationId });
	const sendCancel = (notificationId: string) =>
		store.mutate(asRegistered(sendCancellation), { notificationId });

	const sendLost = (notificationId: string) =>
		store.mutate(asRegistered(sendLostCustomer), { notificationId });

	const row = (id: string) => store.docs('customerNotifications').find((doc) => doc._id === id);

	/** What each recipient's child enqueue received, in send order. */
	const enqueued = () =>
		store.childArgs(ENQUEUE) as Array<{
			to: string;
			subject: string;
			html: string;
			text: string;
			template: string;
		}>;

	return {
		store,
		seed,
		preference,
		ledgerRow,
		cancellationRow,
		lostRow,
		send,
		sendCancel,
		sendLost,
		row,
		enqueued
	};
}

/** Stub the email capability as configured, the way the deployment sets it. */
export function configureEmail() {
	vi.stubEnv('RESEND_API_KEY', 're_test');
	vi.stubEnv('AUTH_EMAIL', 'notify@example.com');
	vi.stubEnv('EMAIL_ASSET_URL', 'https://assets.example.com');
	vi.stubEnv('SITE_URL', 'https://app.example.com/');
}

type ComponentDb = { insert(table: string, value: Record<string, unknown>): Promise<string> };

/**
 * Replace the component enqueue with the double described above. `fail`
 * makes the enqueue for one address throw after its content records are
 * written, the way a write limit crossed by the email row does.
 */
export function installResend(fail?: { to: string; error: string }) {
	// `sendEmail` is overloaded; the mock takes the options form and rejects the
	// positional one.
	const sendEmail = async (ctx: unknown, options: SendEmailOptions | string) => {
		if (typeof options === 'string') throw new Error('positional sendEmail is not modelled');
		const db = (ctx as unknown as { db: ComponentDb }).db;
		const content = async (body: string | undefined, mimeType: string) =>
			body === undefined
				? undefined
				: await db.insert('resend:content', {
						content: new TextEncoder().encode(body).buffer,
						mimeType
					});
		const html = await content(options.html, 'text/html');
		const text = await content(options.text, 'text/plain');
		const to = typeof options.to === 'string' ? [options.to] : options.to;
		if (fail && to.includes(fail.to)) throw new Error(fail.error);
		return (await db.insert('resend:emails', {
			from: options.from,
			to,
			subject: options.subject,
			html,
			text,
			headers: options.headers,
			status: 'waiting',
			replyTo: options.replyTo ?? []
		})) as EmailId;
	};
	return vi.spyOn(resend, 'sendEmail').mockImplementation(sendEmail as typeof resend.sendEmail);
}
