// @vitest-environment node
import { Webhook } from 'svix';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components, internal } from '../../../convex/_generated/api';
import {
	createSession,
	harness,
	stubAuthEnv,
	type Harness
} from '../../account/lifecycle.fixtures';
import { CONTACT_SETTING_KEY, FOUNDER_EMAIL_SETTING_KEYS } from '../../emails/founderEmailConfig';
import { resend } from '../../emails/resend';
import {
	createAutumn,
	declinedCharge,
	invoice,
	subscription,
	type Autumn,
	type Invoice,
	type Subscription
} from './autumnModel.fixtures';

/**
 * Which emails the admins get about a customer who starts, leaves or comes back:
 * signed webhook deliveries and the daily check, through the real handlers,
 * actions, admission and senders. Autumn is the model of `autumnModel.fixtures.ts`
 * at `fetch`; the Resend component's enqueue is captured.
 */

vi.mock('@gilhrpenner/convex-files-control', () => ({ registerRoutes: () => {} }));
vi.hoisted(() => vi.stubEnv('RESEND_API_KEY', 're_test'));

const SECRET = `whsec_${Buffer.from('customer-lifecycle-webhook-test').toString('base64')}`;
const ADMIN = 'owner@example.com';
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** The first payment of every story, on day 0. */
const PAID = Date.UTC(2027, 1, 3, 10);
const at = (day: number) => PAID + day * DAY;

type Sent = { to: string; subject: string; text: string; template: string; at: number };
let sent: Sent[] = [];
let autumn: Autumn;

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(PAID);
	stubAuthEnv();
	vi.stubEnv('RESEND_API_KEY', 're_test');
	vi.stubEnv('AUTH_EMAIL', 'notify@example.com');
	vi.stubEnv('EMAIL_ASSET_URL', 'https://assets.example.com');
	vi.stubEnv('AUTUMN_SECRET_KEY', 'am_sk_test_lifecycle');
	vi.stubEnv('AUTUMN_WEBHOOK_SECRET', SECRET);
	sent = [];
	vi.spyOn(resend, 'sendEmail').mockImplementation(async (_ctx, options: unknown) => {
		const { to, subject, text, headers } = options as Sent & {
			headers: Array<{ name: string; value: string }>;
		};
		const template = headers.find(({ name }) => name === 'X-Email-Template')?.value ?? '';
		sent.push({ to, subject, text, template, at: Date.now() });
		return `email_${sent.length}` as never;
	});
	autumn = createAutumn();
	autumn.install();
	for (const method of ['log', 'warn', 'error'] as const) {
		vi.spyOn(console, method).mockImplementation(() => {});
	}
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

const subjects = () => sent.map(({ subject }) => subject);
const last = () => sent[sent.length - 1];

const jobs = (t: Harness) => t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect());
const ledger = (t: Harness) => t.run((ctx) => ctx.db.query('customerNotifications').take(100));

/** Let everything due by now finish, in steps short enough for the pauses inside an action. */
async function settle(t: Harness, pending: () => boolean = () => false) {
	for (let round = 0; round < 2000; round++) {
		await vi.advanceTimersByTimeAsync(250);
		const busy = (await jobs(t)).some(
			({ state, scheduledTime }) =>
				state.kind === 'inProgress' || (state.kind === 'pending' && scheduledTime <= Date.now())
		);
		if (!busy && !pending()) return;
	}
	throw new Error('scheduled functions were still running');
}

/** Move to a day, running the retries due on the way. */
async function goTo(t: Harness, day: number) {
	for (;;) {
		const due = (await jobs(t))
			.filter(({ state, scheduledTime }) => state.kind === 'pending' && scheduledTime < at(day))
			.map(({ scheduledTime }) => scheduledTime);
		if (due.length === 0) break;
		await vi.advanceTimersByTimeAsync(Math.max(0, Math.min(...due) - Date.now()));
		await settle(t);
	}
	await vi.advanceTimersByTimeAsync(Math.max(0, at(day) - Date.now()));
	await settle(t);
}

async function post(t: Harness, userId: string, id: string) {
	const body = JSON.stringify({ type: 'billing.updated', data: { customer_id: userId } });
	const now = new Date();
	return await t.fetch('/autumn-webhook', {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'svix-id': id,
			'svix-timestamp': String(Math.floor(now.getTime() / 1000)),
			'svix-signature': new Webhook(SECRET).sign(id, now, body)
		},
		body
	});
}

let deliveries = 0;
async function webhook(t: Harness, userId: string, id = `msg_${++deliveries}`) {
	const response = await post(t, userId, id);
	expect(response.status).toBe(200);
	await settle(t);
}

async function dailyCheck(t: Harness) {
	let running = true;
	const check = t
		.action(internal.admin.customerNotifications.observe.observeDaily, { attempt: 1 })
		.finally(() => (running = false));
	await settle(t, () => running);
	await check;
}

async function signUp(t: Harness, name = 'Ada', signedUpAt = PAID - 2 * DAY) {
	const user = (await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'user',
			data: {
				name,
				email: `${name.toLowerCase()}@example.com`,
				emailVerified: true,
				createdAt: signedUpAt,
				updatedAt: signedUpAt
			}
		}
	})) as { _id: string };
	return user._id;
}

async function start() {
	const t = harness();
	await t.run((ctx) =>
		ctx.db.insert('adminNotificationPreferences', {
			email: ADMIN,
			isAdminUser: false,
			notifyNewSupportTickets: true,
			notifyUserReplies: true,
			notifyNewSignups: true,
			notifyNewCustomers: true,
			notifyCancellations: true,
			createdAt: PAID,
			updatedAt: PAID
		})
	);
	return { t, userId: await signUp(t) };
}

/** The customer buys Pro: Stripe creates the invoice, Autumn records the plan seconds later. */
function buys(userId: string, now = Date.now()) {
	autumn.invoices.push(invoice(userId, now));
	const plan = subscription(userId, now + 8 * SECOND);
	autumn.subscriptions.push(plan);
	return plan;
}

/** Stripe bills the next period and declines the card. */
function declines(plan: Subscription, days: number[]): Invoice {
	const open = invoice(plan.customer_id, at(days[0]!), { status: 'open', amount_paid: 0 });
	autumn.invoices.push(open);
	autumn.charges.push(...days.map((day) => declinedCharge(open.stripe_id, at(day) + MINUTE)));
	plan.past_due = true;
	return open;
}

const cancels = (plan: Subscription, day: number, accessUntil = plan.current_period_end) =>
	Object.assign(plan, { canceled_at: at(day), expires_at: accessUntil });
const resumes = (plan: Subscription) =>
	Object.assign(plan, { canceled_at: null, expires_at: null });
const ends = (plan: Subscription, day: number, canceledAt = at(day)) =>
	Object.assign(plan, {
		status: 'expired',
		past_due: false,
		canceled_at: canceledAt,
		expires_at: at(day),
		current_period_start: null,
		current_period_end: null
	});

const WON = 'New customer: Ada paid $10.00';
const BACK = 'Customer is back: Ada, $10.00/mo';

describe('a customer who pays', () => {
	it('is reported once, with redelivered and simultaneous webhooks', async () => {
		const { t, userId } = await start();
		buys(userId);
		const responses = await Promise.all([post(t, userId, 'msg_same'), post(t, userId, 'msg_same')]);
		await settle(t);
		await webhook(t, userId, 'msg_same');
		await goTo(t, 1);
		await webhook(t, userId);

		expect(responses.map(({ status }) => status)).toEqual([200, 200]);
		expect(subjects()).toEqual([WON]);
		expect(sent[0]).toMatchObject({ to: ADMIN, template: 'new-customer' });
	});

	it('is not introduced again after a long history of cancellations', async () => {
		const { t, userId } = await start();
		const plan = buys(userId);
		await webhook(t, userId);
		for (let day = 1; day <= 25; day++) {
			await goTo(t, day);
			cancels(plan, day);
			await webhook(t, userId);
		}
		expect(subjects().filter((subject) => subject === WON)).toHaveLength(1);
		expect(sent).toHaveLength(26);
	});

	it.each([
		['whose invoices all came to zero', { total: 0 }],
		['who paid for another plan', { plan_ids: ['enterprise'] }],
		['whose first invoice is still open', { status: 'open' }]
	])('is not reported when it is one %s', async (_label, overrides) => {
		const { t, userId } = await start();
		buys(userId);
		Object.assign(autumn.invoices[0]!, overrides);
		await webhook(t, userId);
		await dailyCheck(t);
		expect(sent).toEqual([]);
	});

	it('writes nothing for a deleted account or while the webhook secret is unset', async () => {
		const { t, userId } = await start();
		buys(userId);
		await webhook(t, 'user_deleted');
		buys('user_deleted');
		await webhook(t, 'user_deleted');
		expect((await post(t, userId, 'msg_paused')).status).toBe(200);
		vi.stubEnv('AUTUMN_WEBHOOK_SECRET', undefined);
		await settle(t);
		await dailyCheck(t);
		expect(await ledger(t)).toEqual([]);
	});
});

describe('a customer whose card is declined', () => {
	it('is reported lost at the end, with every declined charge', async () => {
		const { t, userId } = await start();
		const plan = buys(userId);
		await webhook(t, userId);
		await goTo(t, 40);
		const open = declines(plan, [30, 33, 37, 40]);
		autumn.charges.push(
			declinedCharge('in_of_another_customer', at(35)),
			// Stripe delivered this event to Autumn twice.
			declinedCharge(open.stripe_id, at(37) + 2 * MINUTE, autumn.charges[2]!.stripe.event_id)
		);
		await webhook(t, userId);
		expect(subjects()).toEqual([WON]);

		await goTo(t, 40.1);
		open.status = 'uncollectible';
		ends(plan, 40.1);
		await webhook(t, userId);
		await goTo(t, 41);

		expect(subjects()).toEqual([WON, 'Ada lost after 40 d 2 h, payment failed']);
		expect(last()).toMatchObject({ to: ADMIN, template: 'lost-customer' });
		const text = last()!.text;
		expect(text).toContain('Pro ended for Ada');
		expect(text).toMatch(/4 payments of \$10\.00 failed \(Fri, Mar 5, 10:01\)/);
		expect(text).toMatch(/Mon, Mar 8, 10:01/);
		expect(text).toMatch(/Mon, Mar 15, 10:01/);
		expect(text).toMatch(/Plan ended \(.+\)\s+The payment failed/);
	});

	it('is not reported when a later attempt succeeds', async () => {
		const { t, userId } = await start();
		const plan = buys(userId);
		await webhook(t, userId);
		await goTo(t, 33);
		declines(plan, [30, 33]).status = 'paid';
		plan.past_due = false;
		await webhook(t, userId);
		await dailyCheck(t);
		expect(subjects()).toEqual([WON]);
	});

	it('is reported once when they cancel while the payment is open', async () => {
		const { t, userId } = await start();
		const plan = buys(userId);
		await webhook(t, userId);
		await goTo(t, 34);
		declines(plan, [30, 33]);
		cancels(plan, 34, at(60));
		await webhook(t, userId);
		await webhook(t, userId);
		expect(subjects()).toEqual([WON, 'Cancellation: Ada canceled after 34 d']);
		expect(last()!.text).toContain('2 payments of $10.00 failed');

		await goTo(t, 40);
		ends(plan, 40);
		await webhook(t, userId);
		await dailyCheck(t);
		await goTo(t, 42);
		expect(sent).toHaveLength(2);
	});

	it('gets one email when the cancellation, the declined card and the end arrive together', async () => {
		const { t, userId } = await start();
		const plan = buys(userId);
		await webhook(t, userId);
		await goTo(t, 40);
		declines(plan, [30, 33]);
		ends(plan, 39, at(36));
		await Promise.all([post(t, userId, 'msg_a'), post(t, userId, 'msg_b')]);
		await settle(t);
		await webhook(t, userId, 'msg_a');
		await dailyCheck(t);

		expect(subjects()).toEqual([WON, 'Ada lost after 39 d, payment failed']);
		const text = last()!.text;
		expect(text).toContain('2 payments of $10.00 failed');
		expect(text).toMatch(/Canceled \(.+\)\s+Access until/);
	});
});

describe('a customer who cancels', () => {
	it('is reported at the cancellation and not again when the plan runs out', async () => {
		const { t, userId } = await start();
		const plan = buys(userId);
		await webhook(t, userId);
		await goTo(t, 10);
		cancels(plan, 10);
		await webhook(t, userId, 'msg_cancel');
		await webhook(t, userId, 'msg_cancel');
		await goTo(t, 30.1);
		ends(plan, 30, at(10));
		await webhook(t, userId);
		await dailyCheck(t);
		await goTo(t, 32);
		expect(subjects()).toEqual([WON, 'Cancellation: Ada canceled after 10 d']);
	});

	it('is measured from the first payment after a year of renewals, over the last 30 days', async () => {
		const { t, userId } = await start();
		const plan = buys(userId);
		autumn.invoices[0]!.total = 7;
		for (let month = 1; month <= 12; month++) {
			autumn.invoices.push(invoice(userId, at(month * 30)));
		}
		plan.current_period_start = at(360);
		await goTo(t, 365);
		cancels(plan, 365, at(390));
		await webhook(t, userId);
		expect(last()).toMatchObject({ subject: 'Cancellation: Ada canceled after 365 d' });
		expect(last()!.text).toContain('Paid $7.00');
		expect(last()!.text).toContain('Access until Mon, Feb 28');
		expect(last()!.text).toContain('Activity from the 30 days before the cancellation');
	});

	it('of a trial nobody paid for is not reported', async () => {
		const { t, userId } = await start();
		const trial = subscription(userId, at(0), { trial_ends_at: at(14) });
		autumn.subscriptions.push(trial);
		autumn.invoices.push(invoice(userId, at(0), { total: 0 }));
		await goTo(t, 5);
		cancels(trial, 5, at(14));
		await webhook(t, userId);
		await goTo(t, 14.1);
		ends(trial, 14, at(5));
		await webhook(t, userId);
		await dailyCheck(t);
		await goTo(t, 16);
		expect(sent).toEqual([]);
	});

	it('is reported when the plan ends at once', async () => {
		const { t, userId } = await start();
		const plan = buys(userId);
		await webhook(t, userId);
		await goTo(t, 5);
		ends(plan, 5);
		await webhook(t, userId);
		await goTo(t, 6);
		await webhook(t, userId);
		expect(subjects()).toEqual([WON, 'Ada lost after 5 d, plan canceled']);
		expect(last()!.text).toMatch(/Plan ended \(.+\)\s+The plan was canceled/);
		expect(last()!.text).not.toContain('Access until');
	});

	it('is reported once when an admin then ends the canceled plan at once', async () => {
		const { t, userId } = await start();
		const plan = buys(userId);
		await webhook(t, userId);
		await goTo(t, 10);
		cancels(plan, 10);
		await webhook(t, userId);
		await goTo(t, 12);
		ends(plan, 12);
		await webhook(t, userId);
		await goTo(t, 13);
		expect(subjects()).toEqual([WON, 'Cancellation: Ada canceled after 10 d']);
	});

	it('is reported once when Autumn gives the cancellation with and without milliseconds', async () => {
		const { t, userId } = await start();
		const plan = buys(userId);
		await webhook(t, userId);
		await goTo(t, 10.1);
		cancels(plan, 10);
		plan.canceled_at = at(10) + 416;
		await webhook(t, userId);
		plan.canceled_at = at(10);
		await webhook(t, userId);
		ends(plan, 10);
		await webhook(t, userId);
		await goTo(t, 11);
		expect(subjects()).toEqual([WON, 'Cancellation: Ada canceled after 10 d']);
	});

	it('is reported again when they cancel again after they resumed', async () => {
		const { t, userId } = await start();
		const plan = buys(userId);
		await webhook(t, userId);
		await goTo(t, 10);
		cancels(plan, 10);
		await webhook(t, userId);
		await goTo(t, 12);
		resumes(plan);
		await webhook(t, userId);
		await goTo(t, 14);
		cancels(plan, 14);
		await webhook(t, userId);
		expect(subjects().slice(1)).toEqual([
			'Cancellation: Ada canceled after 10 d',
			'Cancellation: Ada canceled after 14 d'
		]);
	});

	it.each([['webhook'], ['daily check']])(
		'is reported lost when the %s saw them resume and the plan ends later',
		async (seenBy) => {
			const { t, userId } = await start();
			const plan = buys(userId);
			await webhook(t, userId);
			await goTo(t, 10);
			cancels(plan, 10);
			await webhook(t, userId);
			await goTo(t, 12);
			resumes(plan);
			await (seenBy === 'webhook' ? webhook(t, userId) : dailyCheck(t));
			await goTo(t, 20);
			ends(plan, 20);
			await webhook(t, userId);
			await goTo(t, 21);
			expect(subjects().slice(1)).toEqual([
				'Cancellation: Ada canceled after 10 d',
				'Ada lost after 20 d, plan canceled'
			]);
		}
	);

	it('keeps the plan when a change of plan is seen between its end and its start', async () => {
		const { t, userId } = await start();
		const plan = buys(userId);
		await webhook(t, userId);
		await goTo(t, 10);
		ends(plan, 10);
		await webhook(t, userId);
		autumn.subscriptions.push(subscription(userId, at(10) + 40 * SECOND));
		await webhook(t, userId);
		await goTo(t, 11);
		await dailyCheck(t);
		expect(subjects()).toEqual([WON]);
	});

	it('is asked by the founder after a webhook, never after a daily check', async () => {
		const { t, userId } = await start();
		const plan = buys(userId);
		await webhook(t, userId);
		await t.run(async (ctx) => {
			for (const [key, value] of [
				[FOUNDER_EMAIL_SETTING_KEYS.cancellation.enabledAt, String(PAID)],
				[CONTACT_SETTING_KEY, userId]
			] as const) {
				await ctx.db.insert('adminSettings', { key, value, updatedAt: PAID, updatedBy: userId });
			}
		});
		await goTo(t, 10);
		cancels(plan, 10);
		const founderSends = () => t.run((ctx) => ctx.db.query('founderEmailSends').take(100));

		await dailyCheck(t);
		expect(subjects()).toEqual([WON, 'Cancellation: Ada canceled after 10 d']);
		expect(await founderSends()).toEqual([]);

		await webhook(t, userId);
		expect(await founderSends()).toHaveLength(1);
		expect(sent.every(({ to }) => to === ADMIN)).toBe(true);
	});
});

describe('a customer who comes back', () => {
	it('is reported once per return and measured from it when they leave again', async () => {
		const { t, userId } = await start();
		ends(buys(userId), 30, at(10));
		await goTo(t, 30.1);
		await webhook(t, userId);
		await goTo(t, 50);
		const again = buys(userId, at(50));
		await webhook(t, userId);
		await webhook(t, userId);
		expect(last()).toMatchObject({ subject: BACK, template: 'new-customer' });
		expect(last()!.text).toContain('Returning customer');
		expect(last()!.text).toContain('Previous plan ended');
		expect(last()!.text).toContain('20 d: last plan to payment');

		await goTo(t, 55);
		cancels(again, 55);
		await webhook(t, userId);
		await dailyCheck(t);
		expect(subjects()).toEqual([
			'Ada lost after 30 d, plan canceled',
			BACK,
			'Cancellation: Ada canceled after 5 d'
		]);
	});

	it('is reported lost again when the second plan ends too', async () => {
		const { t, userId } = await start();
		ends(buys(userId), 30);
		await goTo(t, 30.1);
		await webhook(t, userId);
		await goTo(t, 50);
		const again = buys(userId, at(50));
		await webhook(t, userId);
		await goTo(t, 60);
		ends(again, 60);
		await webhook(t, userId);
		await goTo(t, 61);
		expect(subjects()).toEqual([
			'Ada lost after 30 d, plan canceled',
			BACK,
			'Ada lost after 10 d, plan canceled'
		]);
	});
});

describe('the daily check', () => {
	it('reports a start, a cancellation, an end and a return without any webhook', async () => {
		const { t, userId } = await start();
		const plan = buys(userId);
		await goTo(t, 0.9);
		await dailyCheck(t);
		await goTo(t, 10.9);
		cancels(plan, 10);
		await dailyCheck(t);
		await goTo(t, 11.9);
		resumes(plan);
		await dailyCheck(t);
		await goTo(t, 20.9);
		ends(plan, 20);
		await dailyCheck(t);
		await goTo(t, 40);
		buys(userId);
		await goTo(t, 40.9);
		await dailyCheck(t);
		await dailyCheck(t);
		expect(subjects()).toEqual([
			WON,
			'Cancellation: Ada canceled after 10 d',
			'Ada lost after 20 d, plan canceled',
			BACK
		]);
		expect(sent.map(({ at: sentAt }) => (sentAt - PAID) / DAY).map(Math.floor)).toEqual([
			0, 10, 20, 40
		]);
	});

	it('writes and schedules nothing without news', async () => {
		const { t, userId } = await start();
		const plan = buys(userId);
		const other = await signUp(t, 'Grace');
		const left = buys(other);
		await webhook(t, userId);
		await webhook(t, other);
		await goTo(t, 3);
		ends(left, 3);
		await webhook(t, other);
		await goTo(t, 4);
		cancels(plan, 4);
		await webhook(t, userId);
		const before = [await ledger(t), await jobs(t)];
		const historiesRead = autumn.asked('invoices').length;

		await goTo(t, 5);
		await dailyCheck(t);

		expect(sent).toHaveLength(4);
		expect([await ledger(t), await jobs(t)]).toEqual(before);
		expect(autumn.asked('invoices')).toHaveLength(historiesRead);
	});

	it('starts customers two seconds apart, and a slow one costs nobody else', async () => {
		const { t } = await start();
		for (let index = 0; index < 12; index++) buys(await signUp(t, `Customer${index}`));
		const asked = new Map<string, number>();
		const { fetch } = globalThis;
		vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
			if (!url.endsWith('invoices.list')) return await fetch(url, init);
			const { customer_id: customerId } = JSON.parse(String(init.body)) as { customer_id: string };
			if (asked.size === 0 || asked.keys().next().value === customerId) {
				if (!asked.has(customerId)) asked.set(customerId, Date.now());
				return await new Promise<never>((_, reject) => {
					init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
				});
			}
			asked.set(customerId, Date.now());
			return await fetch(url, init);
		});
		await goTo(t, 0.5);
		await dailyCheck(t);
		await goTo(t, 0.5 + 30 / (24 * 60 * 60));

		expect(sent).toHaveLength(11);
		const starts = [...asked.values()];
		expect(starts).toHaveLength(12);
		expect(starts[11]! - starts[0]!).toBeLessThan(25 * SECOND);
		for (const [index, time] of starts.slice(1).entries()) {
			expect(time - starts[index]!).toBeGreaterThanOrEqual(1.5 * SECOND);
		}
	});

	it('has two chances to see a first payment after a free start', async () => {
		const { t, userId } = await start();
		const plan = buys(userId, at(-60));
		autumn.invoices[0]!.total = 0;
		// The new period starts right after a check, and Stripe charges it an hour later.
		plan.current_period_start = at(0.51);
		await goTo(t, 0.51 + 1 / 24);
		autumn.invoices.push(invoice(userId, Date.now()));
		autumn.outages.set('invoices', 503);
		await goTo(t, 1.6);
		await dailyCheck(t);
		await goTo(t, 2.5);
		expect(sent).toEqual([]);

		autumn.outages.clear();
		await goTo(t, 2.55);
		await dailyCheck(t);
		expect(subjects()).toEqual([WON]);
	});

	it('looks again when Autumn does not answer', async () => {
		const { t, userId } = await start();
		buys(userId);
		autumn.outages.set('subscriptions', 503);
		await dailyCheck(t);
		expect(sent).toEqual([]);
		autumn.outages.clear();
		await goTo(t, 0.5);
		expect(subjects()).toEqual([WON]);
	});
});

describe('an app with customers from before the emails', () => {
	it('never reports plans that ended long ago', async () => {
		const { t, userId } = await start();
		ends(buys(userId, at(-200)), -100);
		ends(buys(userId, at(-60)), -8);
		await webhook(t, userId);
		await dailyCheck(t);
		await goTo(t, 1);
		expect(sent).toEqual([]);
	});

	it('introduces a paying customer on their next billing event, not in the daily check', async () => {
		const { t, userId } = await start();
		const plan = buys(userId, at(-200));
		plan.current_period_start = at(-5);
		await dailyCheck(t);
		expect(sent).toEqual([]);
		await webhook(t, userId);
		await webhook(t, userId);
		expect(subjects()).toEqual([WON]);
	});

	it('introduces one who came back 60 days ago on their next billing event', async () => {
		const { t, userId } = await start();
		ends(buys(userId, at(-200)), -100);
		buys(userId, at(-60));
		await dailyCheck(t);
		expect(sent).toEqual([]);
		await webhook(t, userId);
		await webhook(t, userId);
		expect(subjects()).toEqual([BACK]);
	});

	it('reads one with a renewal in full in at most three daily checks', async () => {
		const { t, userId } = await start();
		buys(userId, at(-60)).current_period_start = at(0);
		for (let day = 0; day < 7; day++) {
			await goTo(t, day + 0.05);
			await dailyCheck(t);
		}
		expect(sent).toEqual([]);
		expect(autumn.asked('invoices').length).toBeLessThanOrEqual(3);
	});

	it('reports the end of an old plan without introducing the customer first', async () => {
		const { t, userId } = await start();
		ends(buys(userId, at(-200)), -1);
		await webhook(t, userId);
		await dailyCheck(t);
		expect(subjects()).toEqual(['Ada lost after 199 d, plan canceled']);
	});
});

describe('reads that fail', () => {
	const lostTo = async () => {
		const { t, userId } = await start();
		const plan = buys(userId);
		await webhook(t, userId);
		await goTo(t, 40);
		declines(plan, [30, 38]);
		ends(plan, 40);
		return { t, userId };
	};

	it('delays the email while the declined charges cannot be read', async () => {
		const { t, userId } = await lostTo();
		autumn.outages.set('logs', 504);
		await webhook(t, userId);
		await goTo(t, 40.9);
		expect(subjects()).toEqual([WON]);

		autumn.outages.clear();
		await dailyCheck(t);
		await goTo(t, 41);
		expect(subjects()).toEqual([WON, 'Ada lost after 40 d, payment failed']);
		expect(last()!.text).toContain('2 payments of $10.00 failed');
	});

	it('sends the email without them when the log stays unreadable', async () => {
		const { t, userId } = await lostTo();
		autumn.outages.set('logs', 504);
		await webhook(t, userId);
		await goTo(t, 41.4);
		await dailyCheck(t);
		expect(subjects()).toEqual([WON]);
		await goTo(t, 41.9);
		await dailyCheck(t);
		expect(subjects()).toEqual([WON, 'Ada lost after 40 d, payment failed']);
		expect(last()!.text).not.toContain('failed (');
	});

	it('reads the plan history again after the webhook was answered', async () => {
		const { t, userId } = await start();
		buys(userId);
		autumn.outages.set('invoices', 503);
		await webhook(t, userId);
		expect(sent).toEqual([]);
		autumn.outages.clear();
		await goTo(t, 0.1);
		expect(subjects()).toEqual([WON]);
	});
});

describe('a customer who closes the account', () => {
	it('was reported by the cancellation the closure requires, and only by it', async () => {
		const { t, userId } = await start();
		const now = Date.now();
		const admin = (await t.mutation(components.betterAuth.adapter.create, {
			input: {
				model: 'user',
				data: {
					name: 'Root',
					email: ADMIN,
					emailVerified: true,
					role: 'admin',
					createdAt: now,
					updatedAt: now
				}
			}
		})) as { _id: string };
		const close = async () => {
			const session = await createSession(t, admin._id);
			return await t
				.withIdentity({ subject: admin._id, sessionId: session.id })
				.action(api.account.closure.closeAccount, { userId });
		};
		const plan = buys(userId);
		await webhook(t, userId);
		await goTo(t, 10);
		expect(await close()).toEqual({ success: false, code: 'ACTIVE_SUBSCRIPTION' });
		cancels(plan, 10);
		await webhook(t, userId);
		expect(await close()).toEqual({ success: true });

		await goTo(t, 30.1);
		ends(plan, 30, at(10));
		await webhook(t, userId);
		await dailyCheck(t);
		await goTo(t, 32);
		expect(subjects()).toEqual([WON, 'Cancellation: Ada canceled after 10 d']);
	});
});
