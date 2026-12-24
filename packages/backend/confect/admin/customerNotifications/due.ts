import * as Schema from 'effect/Schema';
import type { Doc } from '../../../convex/_generated/dataModel';
import type { PaidPeriod } from './billing';
import { lostEpisodeKey } from './ledger';
import { DECLINED_CHARGES_WAIT_MS, REPORT_WITHIN_MS } from './policy';

/**
 * Which emails the ledger still owes for a customer's paid periods. Admission
 * opens rows by these rules, and the daily check uses them to find the customers
 * worth reading in full, so the two cannot disagree. Pure: the ledger rows and
 * the read come from the caller.
 */

const MINUTE = 60 * 1000;

/** Autumn records a plan after Stripe created its first invoice, usually within seconds. */
export const INVOICE_LEAD_MS = 10 * MINUTE;
/** Autumn records a change of plan as an end and a start; a customer who comes back needs longer. */
export const PLAN_CHANGE_MS = 2 * MINUTE;
/** One cancellation can carry milliseconds in one read and whole seconds in another. */
const SAME_CANCELLATION_MS = MINUTE;

/** What a read of the billing was started by. */
export const ReadTriggerSchema = Schema.Literals(['webhook', 'daily']);

/** The times of a paid period. One that still runs has no `endedAt`. */
export const PeriodTimesSchema = Schema.Struct({
	startedAt: Schema.Number,
	paidAt: Schema.Number,
	canceledAt: Schema.optional(Schema.Number),
	endedAt: Schema.optional(Schema.Number)
});
export type PeriodTimes = typeof PeriodTimesSchema.Type;

export const timesOf = ({ startedAt, billing }: PaidPeriod): PeriodTimes => {
	const { firstPayment, current, planEnd } = billing;
	const canceledAt = planEnd ? planEnd.canceledAt : current?.scheduledCancellation?.canceledAt;
	return {
		startedAt,
		paidAt: firstPayment.invoiceAt,
		...(canceledAt !== undefined && { canceledAt }),
		...(planEnd && { endedAt: planEnd.endedAt })
	};
};

export type BillingRead = {
	userId: string;
	trigger: typeof ReadTriggerSchema.Type;
	observedAt: number;
};

type LedgerRow = Pick<
	Doc<'customerNotifications'>,
	'kind' | 'status' | 'episodeKey' | 'billing' | 'observedAt' | 'resumedAt'
>;

const recent = (at: number, { observedAt }: BillingRead) => at >= observedAt - REPORT_WITHIN_MS;

const cancellationOf = (row: LedgerRow) =>
	row.kind === 'cancellation' ? row.billing.current?.scheduledCancellation?.canceledAt : undefined;

/** A cancellation whose email went out or is about to. */
const announced = (row: LedgerRow) => row.status === 'enqueued' || row.status === 'scheduled';

const lossReported = (rows: readonly LedgerRow[], { startedAt }: PeriodTimes, userId: string) =>
	rows.some((row) => row.kind === 'lost' && row.episodeKey === lostEpisodeKey(userId, startedAt));

/**
 * The start of a period: a recent payment no row reports. A webhook also reports
 * an older one, once, while the plan runs and the ledger has no start at all, so a
 * customer from before the emails were on is introduced on their next billing event.
 */
export function startDue(
	rows: readonly LedgerRow[],
	{ startedAt, paidAt, endedAt }: PeriodTimes,
	read: BillingRead
): boolean {
	const starts = rows.filter((row) => row.kind === 'new_customer');
	const reported = starts.some(({ billing }) => {
		const { invoiceAt } = billing.firstPayment;
		return (
			invoiceAt >= startedAt - INVOICE_LEAD_MS && (endedAt === undefined || invoiceAt <= endedAt)
		);
	});
	if (reported || paidAt > read.observedAt) return false;
	if (recent(paidAt, read)) return true;
	return read.trigger === 'webhook' && endedAt === undefined && starts.length === 0;
}

/**
 * The scheduled cancellation of a running plan, once per cancellation. A
 * read that arrives after the end was reported opens none.
 */
export function cancellationDue(
	rows: readonly LedgerRow[],
	period: PeriodTimes,
	read: BillingRead
): boolean {
	const { paidAt, canceledAt, endedAt } = period;
	if (canceledAt === undefined || endedAt !== undefined || canceledAt < paidAt) return false;
	if (read.trigger === 'daily' && !recent(canceledAt, read)) return false;
	return (
		!rows.some((row) => {
			const reported = cancellationOf(row);
			return reported !== undefined && Math.abs(reported - canceledAt) < SAME_CANCELLATION_MS;
		}) && !lossReported(rows, period, read.userId)
	);
}

/**
 * The end of a period, unless a cancellation email already announced it: made
 * inside the period, with no later read that showed the plan running on.
 */
export function endDue(
	rows: readonly LedgerRow[],
	period: PeriodTimes,
	read: BillingRead
): boolean {
	const { startedAt, endedAt } = period;
	if (endedAt === undefined || endedAt > read.observedAt || !recent(endedAt, read)) return false;
	const announcedEnd = rows.some((row) => {
		const canceledAt = cancellationOf(row);
		return (
			canceledAt !== undefined &&
			canceledAt >= startedAt &&
			canceledAt < endedAt + SAME_CANCELLATION_MS &&
			announced(row) &&
			row.resumedAt === undefined
		);
	});
	return !announcedEnd && !lossReported(rows, period, read.userId);
}

/**
 * The announced cancellations a running plan outlived: the customer resumed. A
 * read older than the one that showed the cancellation proves nothing.
 */
export function resumedCancellations<Row extends LedgerRow>(
	rows: readonly Row[],
	{ startedAt, canceledAt, endedAt }: PeriodTimes,
	{ observedAt }: BillingRead
): Row[] {
	if (canceledAt !== undefined || endedAt !== undefined) return [];
	return rows.filter((row) => {
		const reported = cancellationOf(row);
		return (
			reported !== undefined &&
			reported >= startedAt &&
			row.observedAt < observedAt &&
			row.resumedAt === undefined &&
			announced(row)
		);
	});
}

/**
 * Whether an email about a customer who leaves has to wait: for the declined
 * charges it shows, and for a new plan that may still follow the end.
 */
export function mustWait(
	{ canceledAt, endedAt }: PeriodTimes,
	chargesUnread: boolean,
	{ observedAt }: BillingRead
): boolean {
	if (endedAt !== undefined && endedAt > observedAt - PLAN_CHANGE_MS) return true;
	const leftAt = endedAt ?? canceledAt;
	return chargesUnread && leftAt !== undefined && leftAt > observedAt - DECLINED_CHARGES_WAIT_MS;
}

/** Whether admitting these periods would write anything. */
export const hasNews = (
	rows: readonly LedgerRow[],
	periods: readonly PeriodTimes[],
	read: BillingRead
): boolean =>
	periods.some(
		(period) =>
			startDue(rows, period, read) ||
			cancellationDue(rows, period, read) ||
			endDue(rows, period, read) ||
			resumedCancellations(rows, period, read).length > 0
	);
