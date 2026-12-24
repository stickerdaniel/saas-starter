import * as Effect from 'effect/Effect';
import { requireBillingConfiguration } from '../../env';

/**
 * The Autumn reads for the admin customer emails, each classified into a fixed
 * result. A whole read, headers and body, runs under one signal. The webhook
 * awaits the customer read before answering, so that one gets 8 s: a planning
 * allocation inside Svix's 15 s delivery timeout that leaves room for admission.
 *
 * Nothing from the provider leaves this module except the parsed body of a
 * successful read: no status text, error, request or response body is
 * logged, thrown or returned. It never throws.
 */

const AUTUMN_API = 'https://api.useautumn.com/v1';
const READ_TIMEOUT_MS = 8000;
/** The API version that lists ended plans, every invoice and the request log. */
const LIST_VERSION = '2.8.0';
/** The most plans or log entries one list request returns. */
export const LIST_PAGE = 200;
/** A search over a week of log takes seconds, more while Autumn is busy. */
const LOG_TIMEOUT_MS = 30_000;

export type RetryCode =
	| 'autumn_not_ready'
	| 'autumn_rate_limited'
	| 'autumn_unavailable'
	| 'autumn_timeout'
	| 'autumn_network'
	| 'autumn_bad_response';
export type FailedCode = 'billing_unconfigured' | 'autumn_auth' | 'autumn_unexpected_status';

export type CustomerBillingRead =
	/** A 2xx with a JSON body; the normalizer judges its shape. */
	| { kind: 'ok'; data: unknown }
	/** Autumn has no customer with this id. */
	| { kind: 'not_found' }
	/** Worth asking again later. */
	| { kind: 'retry'; code: RetryCode }
	/** Needs an operator; asking again alone will not fix it. */
	| { kind: 'failed'; code: FailedCode };

const retry = (code: RetryCode) => ({ kind: 'retry', code }) as const;
const failed = (code: FailedCode) => ({ kind: 'failed', code }) as const;

function classifyStatus(status: number): CustomerBillingRead | null {
	if (status === 404) return { kind: 'not_found' };
	// Autumn answers 202 while it cannot serve a definitive record.
	if (status === 202) return retry('autumn_not_ready');
	if (status === 429) return retry('autumn_rate_limited');
	if (status === 408 || (status >= 500 && status <= 599)) return retry('autumn_unavailable');
	if (status === 401 || status === 403) return failed('autumn_auth');
	if (status < 200 || status > 299) return failed('autumn_unexpected_status');
	return null;
}

type AutumnRequest = {
	path: string;
	version: string;
	timeoutMs: number;
	/** Sent as JSON in a POST; a request without one is a GET. */
	body?: Record<string, unknown>;
};

const readAutumn = (request: AutumnRequest): Effect.Effect<CustomerBillingRead> =>
	Effect.try(() => requireBillingConfiguration().secretKey).pipe(
		Effect.matchEffect({
			onFailure: () => Effect.succeed(failed('billing_unconfigured')),
			onSuccess: (secretKey) =>
				Effect.promise((signal) => sendRequest(request, secretKey, signal)).pipe(
					Effect.timeoutOrElse({
						duration: request.timeoutMs,
						orElse: () => Effect.succeed(retry('autumn_timeout'))
					})
				)
		})
	);

/** Read a customer's products and newest invoices from Autumn. */
export const readCustomerBilling = (customerId: string): Effect.Effect<CustomerBillingRead> =>
	readAutumn({
		path: `customers/${encodeURIComponent(customerId)}?expand=invoices`,
		version: '1.2',
		timeoutMs: READ_TIMEOUT_MS
	});

/** One page of the plans, live or ended, of one customer or of one plan's customers. */
export const readSubscriptionPage = (
	filter: { customer_id: string } | { plan_id: string },
	cursor: string
): Effect.Effect<CustomerBillingRead> =>
	readAutumn({
		path: 'subscriptions.list',
		version: LIST_VERSION,
		timeoutMs: READ_TIMEOUT_MS,
		body: {
			...filter,
			statuses: ['active', 'scheduled', 'expired'],
			start_cursor: cursor,
			limit: LIST_PAGE
		}
	});

/** One page of all invoices of a customer. */
export const readInvoicePage = (
	customerId: string,
	cursor: string
): Effect.Effect<CustomerBillingRead> =>
	readAutumn({
		path: 'invoices.list',
		version: LIST_VERSION,
		timeoutMs: READ_TIMEOUT_MS,
		body: { customer_id: customerId, start_cursor: cursor, limit: LIST_PAGE }
	});

/**
 * The newest declined charges Stripe reported to Autumn between two times, of
 * every customer, newest first. A filter on one invoice or customer, and a range
 * of several weeks, run into the limit of Autumn's search.
 */
export const readDeclinedChargePage = (
	start: number,
	end: number
): Effect.Effect<CustomerBillingRead> =>
	readAutumn({
		path: 'logs.search',
		version: LIST_VERSION,
		timeoutMs: LOG_TIMEOUT_MS,
		body: {
			query: "where source == 'stripe_webhook' and stripe_event_type == 'invoice.payment_failed'",
			range: { start_date: new Date(start).toISOString(), end_date: new Date(end).toISOString() },
			limit: LIST_PAGE
		}
	});

async function sendRequest(
	{ path, version, body }: AutumnRequest,
	secretKey: string,
	signal: AbortSignal
): Promise<CustomerBillingRead> {
	const request = new AbortController();
	const abortRequest = (reason?: unknown) => {
		if (!request.signal.aborted) request.abort(reason);
	};
	signal.addEventListener('abort', () => abortRequest(signal.reason), { once: true });
	const headers = { Authorization: `Bearer ${secretKey}`, 'x-api-version': version };
	let response: Response;
	try {
		response = await fetch(`${AUTUMN_API}/${path}`, {
			...(body === undefined
				? { headers }
				: {
						method: 'POST',
						headers: { ...headers, 'Content-Type': 'application/json' },
						body: JSON.stringify(body)
					}),
			signal: request.signal
		});
	} catch {
		return retry('autumn_network');
	}

	const classified = classifyStatus(response.status);
	if (classified) {
		abortRequest();
		return classified;
	}
	try {
		// The same signal bounds the body: a stalled body rejects when it aborts.
		const data: unknown = JSON.parse(await response.text());
		return { kind: 'ok', data };
	} catch {
		return retry('autumn_bad_response');
	}
}
