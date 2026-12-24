import type { JourneyRequest } from '../journey/source';
import type { Payment } from './billing';
import { LEAVING, NEW_CUSTOMER } from './policy';

type Episode = { episodeKey: string; request: JourneyRequest; sendAt: number };

/** A paid period ends once, so its `lost` episode is named after its start. */
export const lostEpisodeKey = (userId: string, startedAt: number) => `${userId}:${startedAt}`;

/**
 * The frozen facts of a new-customer episode. A customer's first one is keyed by
 * the user and its window opens at signup. A customer who comes back gets one per
 * return, keyed by the start of the new period, and its window opens when the
 * earlier plan ended. The window closes `postPaymentMs` after the payment, and
 * the send waits for that, but never schedules into the past.
 */
export function newCustomerEpisode(
	args: {
		userId: string;
		signupAt: number;
		firstPayment: Payment;
		returned?: { startedAt: number; previousEndedAt: number };
		now: number;
	},
	policy: { postPaymentMs: number } = NEW_CUSTOMER
): Episode {
	const { userId, signupAt, firstPayment, returned, now } = args;
	const paymentAt = firstPayment.invoiceAt;
	const end = paymentAt + policy.postPaymentMs;
	return {
		episodeKey: returned ? `${userId}:${returned.startedAt}` : userId,
		request: {
			episode: 'new_customer',
			userId,
			signupAt,
			paymentAt,
			window: { start: Math.max(signupAt, returned?.previousEndedAt ?? signupAt), end }
		},
		sendAt: Math.max(now, end)
	};
}

type Leaving = { userId: string; signupAt: number; anchor: Payment; now: number };

/** The journey before a customer leaves, starting no earlier than signup. */
const leavingEpisode = (
	{ userId, signupAt, anchor, now }: Leaving,
	episode: 'cancellation' | 'lost',
	leftAt: number,
	lookbackMs: number
): Omit<Episode, 'episodeKey'> => ({
	request: {
		episode,
		userId,
		signupAt,
		paymentAt: anchor.invoiceAt,
		window: { start: Math.max(signupAt, leftAt - lookbackMs), end: leftAt }
	},
	sendAt: now
});

/**
 * The frozen facts of a cancellation episode, one per cancellation time. `anchor`
 * is the payment the email measures from.
 */
export function cancellationEpisode(
	args: Leaving & { canceledAt: number },
	policy: { lookbackMs: number } = LEAVING
): Episode {
	const { userId, canceledAt } = args;
	return {
		episodeKey: `${userId}:${canceledAt}`,
		...leavingEpisode(args, 'cancellation', canceledAt, policy.lookbackMs)
	};
}

/** The frozen facts of a paid period that ended without a cancellation email. */
export function lostEpisode(
	args: Leaving & { startedAt: number; endedAt: number },
	policy: { lookbackMs: number } = LEAVING
): Episode {
	const { userId, startedAt, endedAt } = args;
	return {
		episodeKey: lostEpisodeKey(userId, startedAt),
		...leavingEpisode(args, 'lost', endedAt, policy.lookbackMs)
	};
}
