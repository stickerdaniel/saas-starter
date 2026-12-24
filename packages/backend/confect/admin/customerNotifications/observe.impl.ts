import { FunctionImpl, GroupImpl } from '../../_generated/server';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { env } from '../../../convex/_generated/server';
import refs from '../../_generated/refs';
import { MutationRunner, QueryRunner, Scheduler } from '../../_generated/services';
import type { PaidPeriod } from './billing';
import { timesOf, type BillingRead } from './due';
import observe from './observe.spec';
import {
	readDeclinedCharges,
	readEveryPeriod,
	readPaidPeriods,
	type PeriodHistory
} from './planHistory';
import { REPORT_WITHIN_MS } from './policy';

/**
 * The reads behind the admin customer emails: one customer after a webhook, and
 * once a day every customer whose plans show something the ledger does not, each in
 * a job of its own, so a slow or failing read costs no other customer. A run
 * without news writes and schedules nothing.
 *
 * A read that fails, or an email that has to wait, is tried again after each of
 * these delays. The daily check finds whatever is still missing after the last.
 * The first delay outlasts the wait for a new plan after an end (`PLAN_CHANGE_MS`).
 *
 * Logs carry a fixed code and at most the customer id, never provider text.
 */

const RETRY_DELAYS = [Duration.minutes(3), Duration.minutes(15), Duration.hours(1)];

/** Ledger rows of this many customers are checked in one query. */
const CUSTOMERS_PER_QUERY = 100;
/** Between the starts of two customers the daily check reads in full. */
const CUSTOMER_PAUSE = Duration.seconds(2);

const admission = refs.internal.admin.customerNotifications.admission;
const actions = refs.internal.admin.customerNotifications.observe;

const failWith = (code: string) => () => Effect.fail(code);

/** Whether the customer leaves or left lately, so an email may show declined charges. */
const isLeaving = ({ billing: { current, planEnd } }: PaidPeriod, observedAt: number) =>
	planEnd
		? planEnd.endedAt >= observedAt - REPORT_WITHIN_MS
		: current?.scheduledCancellation !== undefined;

const withDeclinedCharges = ({ period, invoices }: PeriodHistory, observedAt: number) =>
	Effect.gen(function* () {
		const { billing } = period;
		const { endedAt, canceledAt } = timesOf(period);
		const leftAt = endedAt ?? canceledAt;
		if (leftAt === undefined || !isLeaving(period, observedAt)) return { period };
		const { failedPayments, unread } = yield* readDeclinedCharges(invoices, leftAt);
		return {
			period: {
				...period,
				billing: { ...billing, ...(failedPayments.length > 0 && { failedPayments }) }
			},
			unread
		};
	});

/**
 * Read one customer's plan history and admit what the ledger does not have yet.
 * Fails with a fixed code when a later read has to finish the work.
 */
const observeOnce = (userId: string, trigger: BillingRead['trigger']) =>
	Effect.gen(function* () {
		const observedAt = Date.now();
		const history = yield* readPaidPeriods(userId).pipe(
			Effect.mapError(({ code }): string => code)
		);
		const news = yield* (yield* QueryRunner)
			.runQuery(admission.customersWithNews, {
				customers: [{ userId, periods: history.map(({ period }) => timesOf(period)) }],
				trigger,
				observedAt
			})
			.pipe(Effect.catchCause(failWith('admission_failed')));
		if (news.length === 0) return;

		const read = yield* Effect.forEach(history, (entry) => withDeclinedCharges(entry, observedAt));
		const unread = read.find((entry) => entry.unread !== undefined)?.unread;
		const { waiting } = yield* (yield* MutationRunner)
			.runMutation(admission.admitHistory, {
				userId,
				periods: read.map(({ period }) => period),
				chargesUnread: unread !== undefined,
				trigger,
				observedAt
			})
			.pipe(Effect.catchCause(failWith('admission_failed')));
		if (waiting) return yield* Effect.fail(unread ?? 'plan_end_recent');
	});

/** The delay before the attempt after `attempt`, or undefined after the last one. */
const retryDelay = (attempt: number) => RETRY_DELAYS[attempt - 1];

const observeWithRetry = (userId: string, trigger: BillingRead['trigger'], attempt: number) =>
	observeOnce(userId, trigger).pipe(
		Effect.catch((code) =>
			Effect.gen(function* () {
				const delay = retryDelay(attempt);
				if (delay === undefined) return yield* Effect.logError({ code, userId });
				if (code !== 'plan_end_recent') yield* Effect.logWarning({ code, userId });
				yield* (yield* Scheduler).runAfter(delay, actions.observeCustomer, {
					userId,
					trigger,
					attempt: attempt + 1
				});
			})
		)
	);

/** The customers whose listed plans show something the ledger does not. */
const findCustomers = Effect.gen(function* () {
	const observedAt = Date.now();
	const everyone = yield* readEveryPeriod(observedAt).pipe(
		Effect.mapError(({ code }): string => code)
	);
	const customers = everyone.filter(({ periods }) =>
		periods.some(({ endedAt }) => endedAt === undefined || endedAt >= observedAt - REPORT_WITHIN_MS)
	);
	const queries = yield* QueryRunner;
	const found: string[] = [];
	for (let start = 0; start < customers.length; start += CUSTOMERS_PER_QUERY) {
		const news = yield* queries
			.runQuery(admission.customersWithNews, {
				customers: customers.slice(start, start + CUSTOMERS_PER_QUERY),
				trigger: 'daily',
				observedAt
			})
			.pipe(Effect.catchCause(failWith('admission_failed')));
		found.push(...news);
	}
	return found;
});

export default GroupImpl.make(observe).pipe(
	Layer.provide([
		FunctionImpl.make(observe, 'observeCustomer', ({ userId, trigger, attempt }) =>
			Effect.gen(function* () {
				if (env.AUTUMN_WEBHOOK_SECRET) yield* observeWithRetry(userId, trigger, attempt);
				return null;
			})
		),
		FunctionImpl.make(observe, 'observeDaily', ({ attempt }) =>
			Effect.gen(function* () {
				if (!env.AUTUMN_WEBHOOK_SECRET) return null;
				const scheduler = yield* Scheduler;
				const found = yield* findCustomers.pipe(
					Effect.catch((code) =>
						Effect.gen(function* () {
							const delay = retryDelay(attempt);
							yield* Effect.logError({ code, check: 'daily_billing' });
							if (delay !== undefined) {
								yield* scheduler.runAfter(delay, actions.observeDaily, { attempt: attempt + 1 });
							}
							return [];
						})
					)
				);
				for (const [index, userId] of found.entries()) {
					yield* scheduler.runAfter(
						Duration.times(CUSTOMER_PAUSE, index),
						actions.observeCustomer,
						{ userId, trigger: 'daily', attempt: 1 }
					);
				}
				return null;
			})
		)
	]),
	GroupImpl.finalize
);
