import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import type { CustomerBillingRead } from '../admin/customerNotifications/autumnRead';
import { FREE_PLANS } from '../admin/customerNotifications/policy';

/**
 * Whether a paid subscription stops a closure. This is the template's
 * conservative rule, not a statement about Autumn's status semantics: it
 * clears only a free plan, an ended product and a product cancelled to its
 * period end, and fails closed on every read it cannot classify.
 */

export type ClosureBilling = 'clear' | 'ACTIVE_SUBSCRIPTION' | 'BILLING_UNAVAILABLE';

const Product = Schema.Struct({
	id: Schema.String,
	status: Schema.String,
	canceled_at: Schema.optionalKey(Schema.Unknown)
});

const decodeCustomer = Schema.decodeUnknownOption(
	Schema.Struct({ products: Schema.Array(Product) })
);

type Verdict = 'passes' | 'blocks' | 'malformed';

const FREE: ReadonlySet<string> = new Set(FREE_PLANS);

const judge = (product: typeof Product.Type, now: number): Verdict => {
	if (FREE.has(product.id) || product.status === 'expired') return 'passes';
	if (product.status !== 'active') return 'blocks';
	const canceledAt = product.canceled_at;
	if (canceledAt === undefined || canceledAt === null) return 'blocks';
	return typeof canceledAt === 'number' &&
		Number.isFinite(canceledAt) &&
		canceledAt > 0 &&
		canceledAt <= now
		? 'passes'
		: 'malformed';
};

export function classifyForClosure(read: CustomerBillingRead, now: number): ClosureBilling {
	if (read.kind === 'not_found') return 'clear';
	if (read.kind !== 'ok') return 'BILLING_UNAVAILABLE';
	const customer = decodeCustomer(read.data);
	if (Option.isNone(customer)) return 'BILLING_UNAVAILABLE';
	const verdicts = customer.value.products.map((product) => judge(product, now));
	if (verdicts.includes('malformed')) return 'BILLING_UNAVAILABLE';
	return verdicts.includes('blocks') ? 'ACTIVE_SUBSCRIPTION' : 'clear';
}
