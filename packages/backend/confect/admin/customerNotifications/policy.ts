import type { BillingInterval } from './billing';

/**
 * The knobs of the admin customer emails. A fork changes behaviour here
 * rather than in the senders.
 */

/**
 * The Autumn plans whose customers these emails cover, with the interval
 * each one bills (`autumn.config.ts`). A payment or product for any other
 * plan is ignored.
 */
export const ELIGIBLE_PLANS = { pro: 'month' } as const satisfies Record<string, BillingInterval>;
export type EligiblePlans = Readonly<Record<string, BillingInterval>>;

/**
 * The Autumn plans that cost nothing. Every other product, known or not,
 * counts as paid when a closure checks for a running subscription.
 */
export const FREE_PLANS = ['free'] as const;

/**
 * The new-customer email. `postPaymentMs` delays the send after the first
 * payment, and the journey window grows by the same amount, so the email can
 * also show what the customer did right after paying.
 */
export const NEW_CUSTOMER = { postPaymentMs: 0 };

const DAY = 24 * 60 * 60 * 1000;

/**
 * The cancellation and the lost-customer email. Their journey covers the
 * `lookbackMs` before the cancellation or the end of the plan, starting no
 * earlier than signup.
 */
export const LEAVING = { lookbackMs: 30 * DAY };

/**
 * How old a payment, a cancellation or an end may be when it is first seen and
 * still be reported. It keeps an app that turns the emails on from reporting
 * customers it lost long ago. A webhook read reports a running plan and its
 * cancellation at any age.
 */
export const REPORT_WITHIN_MS = 7 * DAY;

/**
 * How long a cancellation or an end waits for declined charges Autumn could not
 * serve. It outlasts one daily check, so a second one still finds them.
 */
export const DECLINED_CHARGES_WAIT_MS = 36 * 60 * 60 * 1000;

/** At most this many recipients get one email. */
export const MAX_RECIPIENTS = 20;

/** Recipient discovery reads at most this many preference rows. */
export const PREFERENCE_SCAN = 500;
