import { Autumn } from '@useautumn/convex';
import type { Customer } from 'autumn-js';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import { components } from '../convex/_generated/api';
import type { ActionCtx } from '../convex/_generated/server';
import { authComponent } from './authServer';
import { isVisitor } from './utils/visitor';
import { postAutumn, readJson, type AutumnResult } from './autumnHttp';
import { requireBillingConfiguration } from './env';

class GuardedAutumn extends Autumn {
	override async getAuthParams(args: Parameters<Autumn['getAuthParams']>[0]) {
		this.options.secretKey = requireBillingConfiguration().secretKey;
		return await super.getAuthParams(args);
	}
}

async function billingCustomer(ctx: Parameters<typeof authComponent.getAuthUser>[0]) {
	const user = await authComponent.getAuthUser(ctx);
	if (!user || isVisitor(user)) return null;

	return {
		customerId: user._id,
		customerData: {
			name: user.name,
			email: user.email
		}
	};
}

const guardedAutumn = (identify: typeof billingCustomer) =>
	new GuardedAutumn(components.autumn, {
		// The wrapper does not construct autumn-js until guarded getAuthParams runs.
		secretKey: '',
		identify
	});

export const autumn = guardedAutumn(billingCustomer);

const browserCustomer = ({ products, features }: Customer) => ({
	products: products.map(({ id, status }) => ({ id, status })),
	features: Object.fromEntries(
		Object.entries(features).map(([featureId, { balance, usage, included_usage }]) => [
			featureId,
			{ balance, usage, included_usage }
		])
	)
});

export async function readCustomer(
	ctx: ActionCtx,
	{ errorOnNotFound }: { readonly errorOnNotFound?: boolean | undefined }
) {
	requireBillingConfiguration();
	const customer = await billingCustomer(ctx);
	if (!customer) {
		if (errorOnNotFound === false) return { data: null, error: null, statusCode: 202 };
		throw new Error('No customer identifier found for Autumn.identify()');
	}
	const answer = await guardedAutumn(async () => customer).customers.create(ctx, {
		id: customer.customerId,
		...customer.customerData
	});
	return { ...answer, data: answer.data && browserCustomer(answer.data) };
}

const decodeCheck = Schema.decodeUnknownOption(Schema.Struct({ allowed: Schema.Boolean }));

const readAllowed = async (response: Response) =>
	Option.getOrUndefined(decodeCheck(await readJson(response)))?.allowed;

const causeOf = (result: Exclude<AutumnResult<unknown>, { kind: 'ok' }>) =>
	result.kind === 'unconfigured' ? 'unconfigured' : result.cause;

async function checkFeature<Granted extends 'counted' | 'allowed'>(
	granted: Granted,
	body: { customer_id: string; feature_id: string } & Record<string, unknown>
) {
	const started = Date.now();
	const result = await postAutumn('/check', body, readAllowed);
	const outcome =
		result.kind === 'ok'
			? result.value
				? granted
				: 'denied'
			: result.kind === 'unconfigured'
				? 'denied'
				: result.kind;
	const line = {
		code: 'autumn_check',
		feature: body.feature_id,
		outcome,
		cause: result.kind === 'ok' ? undefined : causeOf(result),
		ms: Date.now() - started
	};
	if (result.kind === 'rejected' && result.cause === 'auth') console.error(line);
	else if (result.kind === 'ok') console.info(line);
	else console.warn(line);
	return outcome;
}

/** Outcome of an atomic check-and-count usage call. */
export type UsageCheckOutcome = 'counted' | 'denied' | 'rejected' | 'unavailable';

/**
 * Atomically check access to a metered feature and count its usage.
 *
 * Wraps Autumn's `check` with `send_event: true`, which deducts `value`
 * units and computes `allowed` in one server-side operation with
 * overage behavior "reject". Deciding and deducting are a single
 * atomic step on Autumn's side, so concurrent calls serialize there:
 * with N units left, exactly N calls get 'counted' and the rest get
 * 'denied'. A separate check-then-track pair would race instead (all
 * concurrent checks read the same stale balance before any track
 * lands, letting every one of them pass).
 *
 * Outcomes:
 * - 'counted': access granted, `value` units were deducted. The usage
 *   is recorded; no separate track call must follow.
 * - 'denied': access denied or billing is not configured; nothing was
 *   deducted.
 * - 'rejected': Autumn refused the request (401, 403, 429, another 4xx)
 *   or answered without a boolean `allowed`. Callers refuse.
 * - 'unavailable': no answer within the deadline, a transport failure,
 *   a 202, 408 or 5xx. Autumn may still have counted the call, so it is
 *   never refunded.
 *
 * Only valid for metered features with a usage amount known up front
 * (Autumn rejects `send_event` for boolean features and publishable
 * keys). If the operation the usage pays for can still fail afterwards,
 * compensate with `refundUsage` in the failure path.
 */
export async function checkAndCountUsage({
	customerId,
	featureId,
	value = 1
}: {
	customerId: string;
	featureId: string;
	value?: number;
}): Promise<UsageCheckOutcome> {
	return await checkFeature('counted', {
		customer_id: customerId,
		feature_id: featureId,
		// Doubles as the deducted amount when send_event is true
		required_balance: value,
		send_event: true
	});
}

export async function checkUsage({
	customerId,
	featureId
}: {
	customerId: string;
	featureId: string;
}): Promise<'allowed' | 'denied' | 'rejected' | 'unavailable'> {
	return await checkFeature('allowed', { customer_id: customerId, feature_id: featureId });
}

/** Outcome of a best-effort usage refund. */
export type RefundUsageOutcome =
	{ status: 'refunded' } | { status: 'failed'; cause: ReturnType<typeof causeOf> };

/**
 * Credit back usage previously counted by `checkAndCountUsage`, for
 * when the operation the usage paid for failed afterwards. Negative
 * track values credit the balance (documented Autumn behavior).
 *
 * Best effort: failures return a structured outcome and are logged
 * without request or provider details. They are never thrown, so a
 * refund failure cannot mask the original failure.
 */
export async function refundUsage({
	customerId,
	featureId,
	value = 1
}: {
	customerId: string;
	featureId: string;
	value?: number;
}): Promise<RefundUsageOutcome> {
	const result = await postAutumn(
		'/track',
		{ customer_id: customerId, feature_id: featureId, value: -value },
		async () => null
	);
	if (result.kind === 'ok') return { status: 'refunded' };
	const failure = { status: 'failed', cause: causeOf(result) } as const;
	console.error({ code: 'autumn_refund_failed', feature: featureId, cause: failure.cause });
	return failure;
}
