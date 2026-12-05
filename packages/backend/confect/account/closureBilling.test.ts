import { describe, expect, it } from 'vitest';
import payingActiveCouponCard from '../admin/customerNotifications/__fixtures__/autumn/paying-active-coupon-card.json';
import payingScheduledCancelLink from '../admin/customerNotifications/__fixtures__/autumn/paying-scheduled-cancel-link.json';
import zeroTotalAnnualActive from '../admin/customerNotifications/__fixtures__/autumn/zero-total-annual-active.json';
import zeroTotalEndedA from '../admin/customerNotifications/__fixtures__/autumn/zero-total-ended-a.json';
import zeroTotalEndedB from '../admin/customerNotifications/__fixtures__/autumn/zero-total-ended-b.json';
import type { CustomerBillingRead } from '../admin/customerNotifications/autumnRead';
import { classifyForClosure } from './closureBilling';

const RECORDED = Date.parse('2026-10-07T12:00:00Z');
const ok = (data: unknown): CustomerBillingRead => ({ kind: 'ok', data });
const customer = (...products: Array<Record<string, unknown>>) => ok({ products });
const paid = (status: string, canceled_at?: unknown) => ({
	id: 'pro',
	status,
	...(canceled_at === undefined ? {} : { canceled_at })
});

describe('billing preflight of a closure', () => {
	it.each([
		['an active paid plan', payingActiveCouponCard, 'ACTIVE_SUBSCRIPTION'],
		['an annual paid plan', zeroTotalAnnualActive, 'ACTIVE_SUBSCRIPTION'],
		['a plan cancelled to its period end', payingScheduledCancelLink, 'clear'],
		['an ended plan', zeroTotalEndedA, 'clear'],
		['another ended plan', zeroTotalEndedB, 'clear']
	])('classifies the measured read of %s', (_name, fixture, expected) => {
		expect(classifyForClosure(ok(fixture.data), RECORDED)).toBe(expected);
	});

	it.each([
		['no customer', { kind: 'not_found' } as const, 'clear'],
		['the free plan', customer({ id: 'free', status: 'active' }), 'clear'],
		['an expired paid plan', customer(paid('expired')), 'clear'],
		['an active plan with a past stamp', customer(paid('active', RECORDED - 1)), 'clear'],
		['an active plan stamped now', customer(paid('active', RECORDED)), 'clear'],
		['an active plan without a stamp', customer(paid('active')), 'ACTIVE_SUBSCRIPTION'],
		['an active plan with a null stamp', customer(paid('active', null)), 'ACTIVE_SUBSCRIPTION'],
		['a trial (constructed)', customer(paid('trialing')), 'ACTIVE_SUBSCRIPTION'],
		[
			'a stamped trial (constructed)',
			customer(paid('trialing', RECORDED - 1)),
			'ACTIVE_SUBSCRIPTION'
		],
		['a past due plan (constructed)', customer(paid('past_due')), 'ACTIVE_SUBSCRIPTION'],
		['a scheduled plan (constructed)', customer(paid('scheduled')), 'ACTIVE_SUBSCRIPTION'],
		[
			'a stamped unknown status (constructed)',
			customer(paid('paused', RECORDED - 1)),
			'ACTIVE_SUBSCRIPTION'
		],
		[
			'a cancelled plan beside an uncancelled one (constructed)',
			customer(paid('active', RECORDED - 1), { id: 'addon', status: 'active' }),
			'ACTIVE_SUBSCRIPTION'
		],
		[
			'an unknown active product with a valid stamp',
			customer({ id: 'enterprise', status: 'active', canceled_at: RECORDED - 1 }),
			'clear'
		],
		['an unknown expired product', customer({ id: 'enterprise', status: 'expired' }), 'clear'],
		[
			'an unknown active product without a stamp',
			customer({ id: 'enterprise', status: 'active' }),
			'ACTIVE_SUBSCRIPTION'
		],
		['a zero stamp', customer(paid('active', 0)), 'BILLING_UNAVAILABLE'],
		['a negative stamp', customer(paid('active', -1)), 'BILLING_UNAVAILABLE'],
		['a future stamp', customer(paid('active', RECORDED + 1)), 'BILLING_UNAVAILABLE'],
		['a text stamp', customer(paid('active', '2026-10-01')), 'BILLING_UNAVAILABLE'],
		['a body without products', ok({ id: 'user' }), 'BILLING_UNAVAILABLE'],
		['a product without status', customer({ id: 'pro' }), 'BILLING_UNAVAILABLE'],
		['a body that is not a record', ok('nope'), 'BILLING_UNAVAILABLE'],
		[
			'Autumn not ready (202)',
			{ kind: 'retry', code: 'autumn_not_ready' } as const,
			'BILLING_UNAVAILABLE'
		],
		[
			'a rate limit (429)',
			{ kind: 'retry', code: 'autumn_rate_limited' } as const,
			'BILLING_UNAVAILABLE'
		],
		[
			'an outage (500)',
			{ kind: 'retry', code: 'autumn_unavailable' } as const,
			'BILLING_UNAVAILABLE'
		],
		['a timeout', { kind: 'retry', code: 'autumn_timeout' } as const, 'BILLING_UNAVAILABLE'],
		['a refused key', { kind: 'failed', code: 'autumn_auth' } as const, 'BILLING_UNAVAILABLE']
	])('classifies %s', (_name, read, expected) => {
		expect(classifyForClosure(read, RECORDED)).toBe(expected);
	});
});
