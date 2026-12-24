import { t, type SupportedLocale } from '../../i18n/translations';
import { coverageNotes, orderSteps, pickTiles, type PresentedJourney } from '../journey/collect';
import { createClock, formatDuration, type JourneyFormat } from '../journey/format';
import type { JourneyMetric, JourneyRequest, JourneyStep } from '../journey/source';
import { JOURNEY_RAIL_THEME, JOURNEY_TILE_THEME } from '@repo/emails/src/journey-theme.ts';
import type {
	CustomerJourney,
	NewCustomerAdminNotificationEmailData
} from '@repo/emails/src/templates/types.ts';
import type { FailedPayment, FrozenBilling, Payment, PlanEnd } from './billing';

/**
 * Builds the journey part of an admin customer email from a ledger row and
 * the presented sources, per recipient. The only place that knows both the
 * billing facts and the sources: it adds the billing milestones, decides
 * where they sit among source steps, and picks the lead tiles and the inbox
 * preview. The template renders what it returns.
 */

/** Set for a customer who paid before; `cadence` is null when the payment was for another plan. */
type Returned = NewCustomerAdminNotificationEmailData['returned'];

export type ComposedNewCustomer = {
	amount: string;
	returned: Returned;
	previewText: string;
	journey: CustomerJourney;
};

export type ComposedCancellation = {
	/** From the payment to the cancellation. */
	duration: string;
	previewText: string;
	journey: CustomerJourney;
};

export type ComposedLostCustomer = {
	/** From the payment to the end of the plan. */
	duration: string;
	/** The display name of the plan that ended. */
	plan: string;
	reason: PlanEnd['reason'];
	previewText: string;
	journey: CustomerJourney;
};

type ComposeArgs = {
	billing: FrozenBilling;
	presented: PresentedJourney;
	format: JourneyFormat;
};

/** An invoice total in its own currency, in the recipient's locale. */
export function formatAmount(
	{ total, currency }: Pick<Payment, 'total' | 'currency'>,
	locale: SupportedLocale
): string {
	try {
		return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(total);
	} catch {
		// A currency code the runtime does not know still shows the amount.
		const number = new Intl.NumberFormat(locale, { minimumFractionDigits: 2 }).format(total);
		return `${number} ${currency}`;
	}
}

/** The plan's display name from the pricing copy, or its id when it has none. */
function planName(planId: string, locale: SupportedLocale): string {
	const key = `pricing.tiers.${planId}.name`;
	const name = t(locale, key);
	return name === key ? planId : name;
}

/**
 * The steps the billing facts add. At equal times they keep this order and
 * come before source steps, so signup opens the rail and the payment leads
 * whatever happened at the same instant.
 */
function milestones(
	billing: FrozenBilling,
	request: JourneyRequest,
	amount: string,
	locale: SupportedLocale
): JourneyStep[] {
	const { firstPayment, previousEndedAt } = billing;
	const returned: JourneyStep[] =
		previousEndedAt === undefined
			? []
			: [
					{
						key: 'paid:previous_plan_ended',
						at: previousEndedAt,
						title: t(locale, 'email.customer_journey.milestone.previous_plan_ended'),
						lines: [],
						tone: 'neutral'
					}
				];
	return [
		{
			key: 'signup:signed_up',
			at: request.signupAt,
			title: t(locale, 'email.customer_journey.milestone.signed_up'),
			lines: [],
			tone: 'neutral'
		},
		...returned,
		{
			key: 'paid:paid',
			at: firstPayment.invoiceAt,
			title: t(locale, 'email.customer_journey.milestone.paid', { amount }),
			lines: [
				t(locale, `email.customer_journey.milestone.plan.${firstPayment.interval}`, {
					plan: planName(firstPayment.planId, locale)
				})
			],
			tone: 'paid'
		}
	];
}

/**
 * The step at the cancellation, with the day access ends when the billing read
 * had one that lies after it.
 */
function canceledStep(
	{ canceledAt, accessUntil }: { canceledAt: number; accessUntil?: number },
	format: JourneyFormat
): JourneyStep {
	const { locale } = format;
	return {
		key: 'canceled:canceled',
		at: canceledAt,
		title: t(locale, 'email.customer_journey.milestone.canceled'),
		lines:
			accessUntil === undefined || accessUntil <= canceledAt
				? []
				: [
						t(locale, 'email.customer_journey.milestone.access_until', {
							date: createClock(format).date(accessUntil)
						})
					],
		tone: 'canceled'
	};
}

/**
 * One step for the declined charges of one amount, at the first of them, with the
 * time of each other one below.
 */
function failedPaymentSteps(
	failedPayments: readonly FailedPayment[],
	format: JourneyFormat
): JourneyStep[] {
	const { locale } = format;
	const clock = createClock(format);
	const byAmount = new Map<string, FailedPayment[]>();
	for (const failure of failedPayments) {
		const amount = formatAmount(failure, locale);
		byAmount.set(amount, [...(byAmount.get(amount) ?? []), failure]);
	}
	return [...byAmount].flatMap(([amount, [first, ...others]]) =>
		first === undefined
			? []
			: [
					{
						key: 'paid:failed',
						at: first.at,
						title:
							others.length === 0
								? t(locale, 'email.customer_journey.milestone.payment_failed', { amount })
								: t(locale, 'email.customer_journey.milestone.payments_failed', {
										amount,
										count: others.length + 1
									}),
						lines: others.map(({ at }) => clock.time(at, first.at)),
						tone: 'problem' as const
					}
				]
	);
}

/**
 * The inbox preview: the counted tiles, such as "14 AI chat messages before
 * paying", or `fallback` when no tile has a count. A tile without a count is
 * unknown and a zero says nothing, so neither is named.
 */
function previewText(tiles: readonly JourneyMetric[], fallback: string) {
	const counted = tiles.filter((tile) => tile.count && tile.count.n > 0);
	return counted.length > 0
		? counted.map((tile) => `${tile.value} ${tile.label}`).join(', ')
		: fallback;
}

/** The lead tile and the source tiles, the rail in time order, and its notes. */
function composeJourney(
	lead: JourneyMetric,
	steps: readonly JourneyStep[],
	{ presented, format }: Pick<ComposeArgs, 'presented' | 'format'>
) {
	return {
		tiles: pickTiles([lead], presented),
		steps: orderSteps(steps),
		notes: coverageNotes(presented, format),
		theme: { rail: JOURNEY_RAIL_THEME, tiles: JOURNEY_TILE_THEME }
	} satisfies CustomerJourney;
}

const sourceSteps = (presented: PresentedJourney) =>
	presented.sources.flatMap((source) => source.steps);

/**
 * The new-customer email's journey: signup, the payment, then the sources in
 * registry order. A customer who comes back is measured from the end of the
 * earlier plan, which the rail shows.
 */
export function composeNewCustomer(args: ComposeArgs): ComposedNewCustomer {
	const { billing, presented, format } = args;
	const { request } = presented;
	const { locale } = format;
	const { firstPayment, current, previousEndedAt } = billing;
	const amount = formatAmount(firstPayment, locale);
	const returned: Returned =
		previousEndedAt === undefined
			? null
			: { cadence: current?.planId === firstPayment.planId ? firstPayment.interval : null };
	const duration = formatDuration(
		firstPayment.invoiceAt - (previousEndedAt ?? request.signupAt),
		locale
	);
	const lead: JourneyMetric = returned
		? {
				key: 'paid:previous_plan_to_paid',
				label: t(locale, 'email.customer_journey.milestone.previous_plan_to_paid'),
				value: duration
			}
		: {
				key: 'paid:signup_to_paid',
				label: t(locale, 'email.customer_journey.milestone.signup_to_paid'),
				value: duration
			};
	const journey = composeJourney(
		lead,
		[...milestones(billing, request, amount, locale), ...sourceSteps(presented)],
		args
	);
	return {
		amount,
		returned,
		previewText: previewText(
			journey.tiles,
			returned
				? t(locale, 'email.returning_customer.preview', { duration })
				: t(locale, 'email.new_customer.preview', { duration })
		),
		journey
	};
}

/**
 * The journey of a customer who leaves: signup and the payment, shown even when
 * they fall before the window, the sources in registry order, the declined
 * charges, then `closing`, which ends the rail at equal times.
 */
function composeLeaving(
	args: ComposeArgs,
	lead: Omit<JourneyMetric, 'value'>,
	closing: readonly JourneyStep[]
) {
	const { billing, presented, format } = args;
	const { request } = presented;
	const { locale } = format;
	const amount = formatAmount(billing.firstPayment, locale);
	const duration = formatDuration(request.window.end - request.paymentAt, locale);
	const journey = composeJourney(
		{ ...lead, value: duration },
		[
			...milestones(billing, request, amount, locale),
			...sourceSteps(presented),
			...failedPaymentSteps(billing.failedPayments ?? [], format),
			...closing
		],
		args
	);
	return { duration, journey };
}

/** The cancellation email's journey, which the cancellation closes. */
export function composeCancellation(args: ComposeArgs): ComposedCancellation {
	const { billing, presented, format } = args;
	const { locale } = format;
	const { duration, journey } = composeLeaving(
		args,
		{
			key: 'canceled:paid_to_canceled',
			label: t(locale, 'email.customer_journey.milestone.paid_to_canceled')
		},
		[
			canceledStep(
				{
					canceledAt: presented.request.window.end,
					accessUntil: billing.current?.scheduledCancellation?.accessUntil
				},
				format
			)
		]
	);
	return {
		duration,
		previewText: previewText(journey.tiles, t(locale, 'email.cancellation.preview', { duration })),
		journey
	};
}

/**
 * The lost-customer email's journey, which the end of the plan and its reason
 * close, after the cancellation when no email reported that.
 */
export function composeLostCustomer(args: ComposeArgs): ComposedLostCustomer {
	const { billing, format } = args;
	const { locale } = format;
	const { planEnd } = billing;
	if (!planEnd) throw new Error('plan_end_missing');
	const { planId, endedAt, canceledAt, reason } = planEnd;
	const reasonText = LOST_REASONS[reason](locale);
	const { duration, journey } = composeLeaving(
		args,
		{
			key: 'lost:paid_to_end',
			label: t(locale, 'email.customer_journey.milestone.paid_to_end')
		},
		[
			...(canceledAt === undefined
				? []
				: [canceledStep({ canceledAt, accessUntil: endedAt }, format)]),
			{
				key: 'lost:plan_ended',
				at: endedAt,
				title: t(locale, 'email.customer_journey.milestone.plan_ended'),
				lines: [reasonText],
				tone: 'canceled'
			}
		]
	);
	return {
		duration,
		plan: planName(planId, locale),
		reason,
		previewText: previewText(journey.tiles, reasonText),
		journey
	};
}

const LOST_REASONS: Record<PlanEnd['reason'], (locale: SupportedLocale) => string> = {
	payment_failed: (locale) => t(locale, 'email.lost_customer.reason.payment_failed'),
	canceled: (locale) => t(locale, 'email.lost_customer.reason.canceled')
};
