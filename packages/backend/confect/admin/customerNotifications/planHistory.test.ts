import * as Effect from 'effect/Effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	createAutumn,
	declinedCharge,
	invoice,
	subscription,
	type Autumn
} from './autumnModel.fixtures';
import { readDeclinedCharges, readEveryPeriod, readPaidPeriods } from './planHistory';

/** What the plan lists, the invoices and the log of Autumn say about one customer. */

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const START = Date.UTC(2027, 0, 4, 9);
const day = (count: number) => START + count * DAY;
const USER = 'user_1';
const PLANS = { pro: 'month', pro_annual: 'year' } as const;

let autumn: Autumn;

beforeEach(() => {
	vi.stubEnv('AUTUMN_SECRET_KEY', 'am_sk_test_history');
	autumn = createAutumn();
	autumn.install();
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

const runs = (from: number, more: Record<string, unknown> = {}) =>
	autumn.subscriptions.push(subscription(USER, from, more));
const ended = (from: number, to: number, more: Record<string, unknown> = {}) =>
	runs(from, { status: 'expired', canceled_at: to, expires_at: to, ...more });
const billed = (at: number, more: Record<string, unknown> = {}) => {
	const row = invoice(USER, at - 9000, more);
	autumn.invoices.push(row);
	return row;
};
const history = () => Effect.runPromise(readPaidPeriods(USER, PLANS));
const periods = async () => (await history()).map(({ period }) => period);

describe('readPaidPeriods', () => {
	it.each(['open', 'uncollectible', 'void'])(
		'names a last invoice left %s as the reason of the end',
		async (status) => {
			ended(day(0), day(40));
			billed(day(0));
			billed(day(30), { status });
			expect((await periods())[0]?.billing.planEnd).toEqual({
				planId: 'pro',
				endedAt: day(40),
				reason: 'payment_failed'
			});
		}
	);

	it('keeps a change of plan inside one period', async () => {
		ended(day(0), day(20));
		runs(day(20) + MINUTE, { plan_id: 'pro_annual' });
		billed(day(0));
		billed(day(20), { plan_ids: ['pro_annual'], total: 100 });
		expect(await periods()).toEqual([
			{
				startedAt: day(0),
				billing: {
					firstPayment: {
						invoiceAt: day(0) - 9000,
						total: 10,
						currency: 'usd',
						planId: 'pro',
						interval: 'month'
					},
					current: { planId: 'pro_annual', interval: 'year' }
				}
			}
		]);
	});

	it('starts a new period for a customer who comes back minutes after the end', async () => {
		ended(day(0), day(44));
		runs(day(44) + 8 * MINUTE);
		billed(day(0));
		billed(day(44) + 8 * MINUTE, { total: 8 });
		expect(
			(await periods()).map(({ startedAt, billing }) => [startedAt, billing.firstPayment.total])
		).toEqual([
			[day(0), 10],
			[day(44) + 8 * MINUTE, 8]
		]);
	});

	it('finds no cancellation while a queued plan goes on after the canceled one', async () => {
		runs(day(0), { canceled_at: day(5), expires_at: day(30) });
		billed(day(0));
		const current = async () => (await periods())[0]?.billing.current?.scheduledCancellation;
		expect(await current()).toEqual({ canceledAt: day(5), accessUntil: day(30) });
		runs(day(30), { plan_id: 'pro_annual', status: 'scheduled' });
		expect(await current()).toBeUndefined();
	});

	it('reads every page', async () => {
		runs(day(0));
		billed(day(0), { total: 7 });
		for (let month = 1; month <= 250; month++) billed(day(month));
		autumn.invoices.reverse();
		expect((await periods())[0]?.billing.firstPayment.total).toBe(7);
		expect(autumn.asked('invoices')).toHaveLength(2);
	});

	it.each([
		['a plan without a start', { started_at: null }],
		['a cancellation that is no time', { canceled_at: 'soon' }]
	])('fails with a code on %s', async (_label, broken) => {
		runs(day(0), broken);
		billed(day(0));
		await expect(Effect.runPromise(Effect.flip(readPaidPeriods(USER)))).resolves.toMatchObject({
			code: 'history_malformed'
		});
	});

	it('asks once more before it gives up on a server error', async () => {
		autumn.outages.set('subscriptions', 503);
		await expect(Effect.runPromise(Effect.flip(readPaidPeriods(USER)))).resolves.toMatchObject({
			code: 'autumn_unavailable'
		});
		expect(autumn.asked('subscriptions')).toHaveLength(2);
	});
});

describe('readDeclinedCharges', () => {
	const charges = async (leftAt: number) => {
		const [{ invoices } = { invoices: [] }] = await history();
		return await Effect.runPromise(readDeclinedCharges(invoices, leftAt));
	};

	it('finds those of every invoice in the 30 days before the customer left', async () => {
		ended(day(0), day(62));
		billed(day(0));
		const settled = billed(day(30));
		const open = billed(day(60), { status: 'open' });
		autumn.charges.push(
			declinedCharge(settled.stripe_id, day(30)),
			declinedCharge(settled.stripe_id, day(33)),
			declinedCharge(settled.stripe_id, day(39)),
			declinedCharge(open.stripe_id, day(61)),
			declinedCharge('in_of_another_customer', day(61))
		);
		const { failedPayments } = await charges(day(62));
		expect(failedPayments.map(({ at }) => at)).toEqual([day(33), day(39), day(61)]);
	});

	it('goes back to the start of the last invoice while Stripe was retrying it', async () => {
		ended(day(0), day(80));
		billed(day(0));
		const open = billed(day(30), { status: 'open' });
		autumn.charges.push(declinedCharge(open.stripe_id, day(31)));
		expect((await charges(day(80))).failedPayments).toHaveLength(1);
	});

	it('searches at most a week per request, and only 30 days for a yearly plan', async () => {
		ended(day(0), day(365), { plan_id: 'pro_annual' });
		billed(day(0), { plan_ids: ['pro_annual'] });
		await charges(day(365));
		const ranges = autumn.asked('logs').flatMap(({ body }) => (body?.range ? [body.range] : []));
		const span = (from: string, to: string) => Date.parse(to) - Date.parse(from);
		for (const { start_date: from, end_date: to } of ranges) {
			expect(span(from, to)).toBeLessThanOrEqual(7 * DAY);
		}
		const from = ranges.map(({ start_date: start }) => start).sort()[0]!;
		expect(Date.parse(from)).toBe(day(335));
	});

	it('finds one behind a full page of other customers', async () => {
		ended(day(0), day(35));
		billed(day(0));
		const open = billed(day(30), { status: 'open' });
		autumn.charges.push(declinedCharge(open.stripe_id, day(30) + MINUTE));
		for (let index = 0; index < 450; index++) {
			autumn.charges.push(declinedCharge(`in_other_${index}`, day(31) + index * MINUTE));
		}
		expect((await charges(day(35))).failedPayments).toHaveLength(1);
	});

	it('returns a code when part of the log cannot be read', async () => {
		ended(day(0), day(35));
		billed(day(0));
		autumn.outages.set('logs', 504);
		expect(await charges(day(35))).toEqual({ failedPayments: [], unread: 'autumn_unavailable' });
	});
});

describe('readEveryPeriod', () => {
	const everyone = (observedAt = day(30)) =>
		Effect.runPromise(readEveryPeriod(observedAt, { pro: 'month' }));

	it('leaves out a trial that ended before anyone paid', async () => {
		ended(day(0), day(14), { trial_ends_at: day(14) });
		expect(await everyone()).toEqual([{ userId: USER, periods: [] }]);
	});

	it('takes the payment from the period that is billed now', async () => {
		runs(day(0), { current_period_start: day(30) });
		expect(await everyone(day(32))).toEqual([
			{ userId: USER, periods: [{ startedAt: day(0), paidAt: day(30) }] }
		]);
	});

	it('takes the start of the plan once the billing period is older than two days', async () => {
		runs(day(0), { current_period_start: day(30) });
		expect(await everyone(day(33))).toEqual([
			{ userId: USER, periods: [{ startedAt: day(0), paidAt: day(0) }] }
		]);
	});

	it('leaves out a row it cannot read and keeps the others', async () => {
		autumn.subscriptions.push(subscription('user_broken', day(0), { started_at: null }));
		runs(day(0));
		expect((await everyone()).map(({ userId }) => userId)).toEqual([USER]);
	});
});
