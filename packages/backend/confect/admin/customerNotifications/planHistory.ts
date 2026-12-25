import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import {
	LIST_PAGE,
	readDeclinedChargePage,
	readInvoicePage,
	readSubscriptionPage,
	type CustomerBillingRead,
	type FailedCode,
	type RetryCode
} from './autumnRead';
import { withRetry } from '../../../shared/effect/retry';
import { isEligible, type FailedPayment, type PaidPeriod } from './billing';
import { INVOICE_LEAD_MS, PLAN_CHANGE_MS, type PeriodTimes } from './due';
import { ELIGIBLE_PLANS, LEAVING, type EligiblePlans } from './policy';

/**
 * The paid periods of a customer, from the plans and invoices Autumn keeps after
 * a plan ends (API 2.8, `subscriptions.list` and `invoices.list`), and the
 * declined charges from its request log (`logs.search`). A plan whose payment is
 * overdue is listed as `active`. Autumn keeps the log of Stripe's webhooks, so a
 * declined charge is one of them that names an invoice of the customer.
 */

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

/** Stripe retries a declined charge for at most two months. */
const RETRY_SPAN_MS = 63 * DAY;
/** The widest range one log search answers. */
const LOG_WINDOW_MS = 7 * DAY;

const CUSTOMER_PAGES = 10;
/** 40,000 plans; the pauses between the pages of one check add up to about three minutes. */
const SWEEP_PAGES = 200;
const SWEEP_PAUSE = '1 second';

export type HistoryFailure = RetryCode | FailedCode | 'history_malformed' | 'history_too_long';

export class HistoryUnavailable extends Data.TaggedError('HistoryUnavailable')<{
	readonly code: HistoryFailure;
	/** Whether asking once more right away can help. */
	readonly transient: boolean;
}> {}

const unavailable = (code: HistoryFailure, transient = false) =>
	Effect.fail(new HistoryUnavailable({ code, transient }));

type Row = Record<string, unknown>;

const isRecord = (value: unknown): value is Row =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const isTime = (value: unknown): value is number =>
	typeof value === 'number' && Number.isFinite(value);

const timeOrNull = (value: unknown): number | null => (isTime(value) ? value : null);

type Page = { list: unknown[]; nextCursor: string | null };

const pageOf = (
	read: Effect.Effect<CustomerBillingRead>
): Effect.Effect<Page, HistoryUnavailable> =>
	withRetry(
		Effect.flatMap(read, (result) => {
			if (result.kind === 'not_found') return Effect.succeed({ list: [], nextCursor: null });
			if (result.kind !== 'ok') return unavailable(result.code, result.kind === 'retry');
			const { data } = result;
			if (!isRecord(data) || !Array.isArray(data.list)) return unavailable('history_malformed');
			const nextCursor =
				typeof data.next_cursor === 'string' && data.next_cursor !== '' ? data.next_cursor : null;
			return Effect.succeed({ list: data.list, nextCursor });
		}),
		{ times: 1, while: (error) => error.transient }
	);

/** Every row of a paged list. A page can be empty while more follow, so only the cursor ends it. */
const readAll = (
	read: (cursor: string) => Effect.Effect<CustomerBillingRead>,
	{ pages, pause }: { pages: number; pause: Effect.Effect<void> }
) =>
	Effect.gen(function* () {
		const rows: unknown[] = [];
		let cursor = '';
		for (let page = 0; page < pages; page++) {
			if (page > 0) yield* pause;
			const { list, nextCursor } = yield* pageOf(read(cursor));
			rows.push(...list);
			if (nextCursor === null) return rows;
			cursor = nextCursor;
		}
		return yield* unavailable('history_too_long');
	});

const readCustomerList = (read: (cursor: string) => Effect.Effect<CustomerBillingRead>) =>
	readAll(read, { pages: CUSTOMER_PAGES, pause: Effect.void });

type Plan = {
	planId: string;
	startedAt: number;
	/** Null while the plan runs. */
	endedAt: number | null;
	canceledAt: number | null;
	accessUntil: number | null;
	trialEndsAt: number | null;
	/** The start of the billing period that runs now. */
	billedAt: number | null;
	/** Queued to start later, so it has not run yet. */
	scheduled: boolean;
};

/** One listed plan, `ignored` when these emails do not cover it. */
function parsePlan(row: unknown, plans: EligiblePlans): Plan | 'ignored' | 'malformed' {
	if (!isRecord(row)) return 'malformed';
	const { plan_id: planId, status, started_at: startedAt } = row;
	if (!isEligible(plans, planId)) return 'ignored';
	const canceledAt = row.canceled_at ?? null;
	if (
		!isTime(startedAt) ||
		(canceledAt !== null && !isTime(canceledAt)) ||
		(status !== 'active' && status !== 'expired' && status !== 'scheduled')
	) {
		return 'malformed';
	}
	const trialEndsAt = timeOrNull(row.trial_ends_at);
	return {
		planId,
		startedAt,
		endedAt:
			status === 'expired'
				? (timeOrNull(row.expires_at) ?? canceledAt ?? trialEndsAt ?? startedAt)
				: null,
		canceledAt,
		accessUntil: timeOrNull(row.expires_at) ?? timeOrNull(row.current_period_end),
		trialEndsAt,
		billedAt: timeOrNull(row.current_period_start),
		scheduled: status === 'scheduled'
	};
}

type Invoice = {
	stripeId: string | null;
	paid: boolean;
	total: number;
	currency: string;
	createdAt: number;
	planId: string;
};

/** One listed invoice, `ignored` when it asked for no money or for another plan. */
function parseInvoice(row: unknown, plans: EligiblePlans): Invoice | 'ignored' | 'malformed' {
	if (!isRecord(row) || !Array.isArray(row.plan_ids)) return 'malformed';
	const planId = row.plan_ids.find((id): id is string => isEligible(plans, id));
	if (planId === undefined || row.status === 'draft') return 'ignored';
	const { total, currency, created_at: createdAt } = row;
	if (!isTime(total) || !isTime(createdAt) || typeof currency !== 'string' || !currency.trim()) {
		return 'malformed';
	}
	if (total <= 0) return 'ignored';
	return {
		stripeId: typeof row.stripe_id === 'string' ? row.stripe_id : null,
		paid: row.status === 'paid',
		total,
		currency: currency.trim(),
		createdAt,
		planId
	};
}

const parseAll = <A extends object>(
	rows: readonly unknown[],
	parse: (row: unknown) => A | 'ignored' | 'malformed'
): Effect.Effect<A[], HistoryUnavailable> => {
	const parsed = rows.map(parse);
	return parsed.includes('malformed')
		? unavailable('history_malformed')
		: Effect.succeed(parsed.filter((row): row is A => typeof row === 'object'));
};

/** Plans without a gap between them, oldest first. */
type Stretch = {
	plans: [Plan, ...Plan[]];
	/** Null while one of the plans runs. */
	endedAt: number | null;
	/** Set when every plan that runs, and every one queued after it, is canceled. */
	cancellation: { canceledAt: number; accessUntil: number | null } | null;
};

function stretches(listed: readonly Plan[]): Stretch[] {
	const found: Stretch[] = [];
	const started = listed.filter((plan) => !plan.scheduled);
	for (const plan of started.sort((a, b) => a.startedAt - b.startedAt)) {
		const last = found[found.length - 1];
		if (last && (last.endedAt === null || plan.startedAt <= last.endedAt + PLAN_CHANGE_MS)) {
			last.plans.push(plan);
			last.endedAt =
				last.endedAt === null || plan.endedAt === null
					? null
					: Math.max(last.endedAt, plan.endedAt);
		} else {
			found.push({ plans: [plan], endedAt: plan.endedAt, cancellation: null });
		}
	}
	const last = found[found.length - 1];
	const running = last?.plans.filter((plan) => plan.endedAt === null) ?? [];
	const newest = running[running.length - 1];
	const goesOn = [...running, ...listed.filter((plan) => plan.scheduled)].some(
		(plan) => plan.canceledAt === null
	);
	if (last && newest && newest.canceledAt !== null && !goesOn) {
		last.cancellation = { canceledAt: newest.canceledAt, accessUntil: newest.accessUntil };
	}
	return found;
}

/** A paid period and the invoices its declined charges are matched against, oldest first. */
export type PeriodHistory = { period: PaidPeriod; invoices: readonly Invoice[] };

function paidPeriod(
	{ plans: covered, endedAt, cancellation }: Stretch,
	invoices: readonly Invoice[],
	plans: EligiblePlans
): PeriodHistory | null {
	const first = invoices.find((invoice) => invoice.paid);
	if (!first) return null;
	const lastPlan = covered[covered.length - 1] ?? covered[0];
	const { planId, canceledAt } = lastPlan;
	const firstPayment = {
		invoiceAt: first.createdAt,
		total: first.total,
		currency: first.currency,
		planId: first.planId,
		interval: plans[first.planId]!
	};
	const { startedAt } = covered[0];
	if (endedAt !== null) {
		return {
			invoices,
			period: {
				startedAt,
				billing: {
					firstPayment,
					current: null,
					planEnd: {
						planId,
						endedAt,
						reason: invoices[invoices.length - 1]?.paid === false ? 'payment_failed' : 'canceled',
						...(canceledAt !== null && canceledAt < endedAt ? { canceledAt } : {})
					}
				}
			}
		};
	}
	return {
		invoices,
		period: {
			startedAt,
			billing: {
				firstPayment,
				current: {
					planId,
					interval: plans[planId]!,
					...(cancellation && {
						scheduledCancellation: {
							canceledAt: cancellation.canceledAt,
							...(cancellation.accessUntil !== null && { accessUntil: cancellation.accessUntil })
						}
					})
				}
			}
		}
	};
}

/** The paid periods of one customer, oldest first, without their declined charges. */
export const readPaidPeriods = (customerId: string, plans: EligiblePlans = ELIGIBLE_PLANS) =>
	Effect.gen(function* () {
		const [planRows, invoiceRows] = yield* Effect.all(
			[
				readCustomerList((cursor) => readSubscriptionPage({ customer_id: customerId }, cursor)),
				readCustomerList((cursor) => readInvoicePage(customerId, cursor))
			],
			{ concurrency: 2 }
		);
		const found = stretches(yield* parseAll(planRows, (row) => parsePlan(row, plans)));
		const invoices = yield* parseAll(invoiceRows, (row) => parseInvoice(row, plans));
		const owned = new Map<Stretch, Invoice[]>(found.map((stretch) => [stretch, []]));
		for (const invoice of invoices.sort((a, b) => a.createdAt - b.createdAt)) {
			const owners = found.filter(
				(stretch) => stretch.plans[0].startedAt - INVOICE_LEAD_MS <= invoice.createdAt
			);
			const owner = owners[owners.length - 1];
			if (owner) owned.get(owner)?.push(invoice);
		}
		return found.flatMap((stretch) => paidPeriod(stretch, owned.get(stretch) ?? [], plans) ?? []);
	});

type Charge = { eventId: string; at: number; invoiceId: string };

function parseCharge(row: unknown): Charge | null {
	if (!isRecord(row) || !isRecord(row.stripe) || typeof row.timestamp !== 'string') return null;
	const { event_id: eventId, object_id: invoiceId } = row.stripe;
	const at = Date.parse(row.timestamp);
	if (typeof invoiceId !== 'string' || !isTime(at)) return null;
	return { eventId: typeof eventId === 'string' ? eventId : `${invoiceId}:${at}`, at, invoiceId };
}

/** The declined charges of every customer in one window; a full page continues before its oldest. */
const readWindow = (start: number, end: number) =>
	Effect.gen(function* () {
		const charges: Charge[] = [];
		let before = end;
		for (let page = 0; page < CUSTOMER_PAGES; page++) {
			const { list } = yield* pageOf(readDeclinedChargePage(start, before));
			const found = list.flatMap((row) => parseCharge(row) ?? []);
			charges.push(...found);
			const oldest = found.reduce((min, { at }) => Math.min(min, at), before);
			// One millisecond of overlap keeps the others at the same instant.
			if (list.length < LIST_PAGE || oldest + 1 >= before) return charges;
			before = oldest + 1;
		}
		return yield* unavailable('history_too_long');
	});

export type DeclinedCharges = {
	failedPayments: FailedPayment[];
	/** Set when part of the log could not be read; the charges of the other parts are there. */
	unread?: HistoryFailure;
};

/**
 * The declined charges around `leftAt`, oldest first: all in the journey before
 * it, and earlier ones of the last invoice while Stripe was still retrying it.
 * Stripe can report one event to Autumn more than once.
 */
export const readDeclinedCharges = (
	invoices: readonly Invoice[],
	leftAt: number
): Effect.Effect<DeclinedCharges> =>
	Effect.gen(function* () {
		const byId = new Map(invoices.map((invoice) => [invoice.stripeId, invoice]));
		const [first] = invoices;
		const last = invoices[invoices.length - 1];
		if (!first || !last) return { failedPayments: [] };
		const shownSince = leftAt - LEAVING.lookbackMs;
		const retriedSince = last.createdAt > leftAt - RETRY_SPAN_MS ? last.createdAt : shownSince;
		const end = leftAt + MINUTE;
		const starts: number[] = [];
		for (
			let start = Math.max(first.createdAt, Math.min(shownSince, retriedSince));
			start < end;
			start += LOG_WINDOW_MS
		) {
			starts.push(start);
		}
		const windows = yield* Effect.forEach(
			starts,
			(start) => Effect.result(readWindow(start, Math.min(start + LOG_WINDOW_MS, end))),
			{ concurrency: 2 }
		);
		const charges = new Map<string, FailedPayment>();
		let unread: HistoryFailure | undefined;
		for (const window of windows) {
			if (window._tag === 'Failure') {
				unread = window.failure.code;
				continue;
			}
			for (const { eventId, at, invoiceId } of window.success) {
				const invoice = byId.get(invoiceId);
				if (invoice) {
					charges.set(eventId, { at, total: invoice.total, currency: invoice.currency });
				}
			}
		}
		return {
			failedPayments: [...charges.values()].sort((a, b) => a.at - b.at),
			...(unread && { unread })
		};
	});

/**
 * How long the start of a billing period counts as a possible first payment. Two
 * daily checks fall into it after the charge, which Stripe makes about an hour
 * after the period starts.
 */
const BILLED_RECENTLY_MS = 50 * 60 * MINUTE;

/**
 * What a stretch says about its times without the invoices. A plan can start free
 * of charge, so the period that is billed now may bring the first payment. Null
 * for a trial that ended before anyone paid.
 */
function stretchTimes(
	{ plans, endedAt, cancellation }: Stretch,
	observedAt: number
): PeriodTimes | null {
	const paidAt = Math.max(
		...plans.map(({ startedAt, trialEndsAt, billedAt }) =>
			Math.max(
				startedAt,
				trialEndsAt ?? 0,
				billedAt !== null && billedAt >= observedAt - BILLED_RECENTLY_MS ? billedAt : 0
			)
		)
	);
	const triedOnly = plans.every(
		(plan) => plan.endedAt !== null && plan.trialEndsAt !== null && plan.endedAt <= plan.trialEndsAt
	);
	if (triedOnly) return null;
	return {
		startedAt: plans[0].startedAt,
		paidAt,
		...(cancellation && { canceledAt: cancellation.canceledAt }),
		...(endedAt !== null && { endedAt })
	};
}

/**
 * The periods of every customer on an eligible plan, live or ended, from the plan
 * lists alone. A row that cannot be parsed is left out: it only decides whom the
 * daily check reads in full.
 */
export const readEveryPeriod = (observedAt: number, plans: EligiblePlans = ELIGIBLE_PLANS) =>
	Effect.gen(function* () {
		const byCustomer = new Map<string, Plan[]>();
		for (const [index, planId] of Object.keys(plans).entries()) {
			if (index > 0) yield* Effect.sleep(SWEEP_PAUSE);
			const rows = yield* readAll((cursor) => readSubscriptionPage({ plan_id: planId }, cursor), {
				pages: SWEEP_PAGES,
				pause: Effect.sleep(SWEEP_PAUSE)
			});
			for (const row of rows) {
				const plan = parsePlan(row, plans);
				if (typeof plan !== 'object' || !isRecord(row) || typeof row.customer_id !== 'string') {
					continue;
				}
				byCustomer.set(row.customer_id, [...(byCustomer.get(row.customer_id) ?? []), plan]);
			}
		}
		return [...byCustomer].map(([userId, listed]) => ({
			userId,
			periods: stretches(listed).flatMap((stretch) => stretchTimes(stretch, observedAt) ?? [])
		}));
	});
