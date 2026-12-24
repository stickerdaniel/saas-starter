import { vi } from 'vitest';

/**
 * An Autumn account in memory, answering `fetch` the way the reads of
 * `autumnRead.ts` see the API. The rows of the three list endpoints have the
 * fields of the example responses in Autumn's API reference (2.8.0,
 * `subscriptions.list`, `invoices.list`, `logs.search`), with invented values.
 * The customer endpoint (1.2) answers only the fields the normalizer reads: the
 * plans that run and the ten newest invoices.
 */

const DAY = 24 * 60 * 60 * 1000;
const MONTH = 30 * DAY;

let ids = 0;

export const subscription = (
	customerId: string,
	startedAt: number,
	overrides: Record<string, unknown> = {}
) => ({
	id: `sub_${++ids}`,
	plan_id: 'pro',
	auto_enable: false,
	add_on: false,
	status: 'active',
	past_due: false,
	canceled_at: null as number | null,
	expires_at: null as number | null,
	trial_ends_at: null as number | null,
	started_at: startedAt,
	current_period_start: startedAt as number | null,
	current_period_end: (startedAt + MONTH) as number | null,
	quantity: 1,
	scope: 'customer',
	customer_id: customerId,
	entity_id: null,
	created_at: startedAt,
	...overrides
});
export type Subscription = ReturnType<typeof subscription>;

export const invoice = (
	customerId: string,
	createdAt: number,
	overrides: Record<string, unknown> = {}
) => {
	const id = ++ids;
	return {
		id: `inv_${id}`,
		customer_id: customerId,
		entity_id: null,
		plan_ids: ['pro'],
		stripe_id: `in_${id}`,
		processor_type: 'stripe',
		status: 'paid',
		total: 10,
		amount_paid: 10,
		refunded_amount: 0,
		currency: 'usd',
		created_at: createdAt,
		hosted_invoice_url: null,
		items: [],
		...overrides
	};
};
export type Invoice = ReturnType<typeof invoice>;

/** What the request log keeps of Stripe's `invoice.payment_failed` webhook. */
export const declinedCharge = (stripeInvoiceId: string, at: number, eventId = `evt_${++ids}`) => ({
	timestamp: new Date(at).toISOString(),
	source: 'stripe_webhook',
	status_code: 200,
	request: { method: 'POST', url: null, path: null },
	context: {
		org_id: 'org_example',
		customer_id: null,
		entity_id: null,
		auth_type: null,
		user_id: null,
		user_email: null
	},
	stripe: { event_id: eventId, event_type: 'invoice.payment_failed', object_id: stripeInvoiceId },
	request_body: null,
	response_body: null
});

type ListBody = {
	customer_id?: string;
	plan_id?: string;
	statuses?: string[];
	start_cursor?: string;
	limit: number;
	range?: { start_date: string; end_date: string };
};
type Resource = 'customers' | 'subscriptions' | 'invoices' | 'logs';
type Request = { resource: Resource; version: string | null; body: ListBody | null };

export function createAutumn() {
	const subscriptions: Subscription[] = [];
	const invoices: Invoice[] = [];
	const charges: Array<ReturnType<typeof declinedCharge>> = [];
	const requests: Request[] = [];
	/** The status a resource answers with instead of its rows. */
	const outages = new Map<Resource, number>();

	const page = (rows: readonly unknown[], { start_cursor: cursor = '', limit }: ListBody) => {
		const start = cursor === '' ? 0 : Number(cursor);
		const end = start + limit;
		const more = end < rows.length;
		return { list: rows.slice(start, end), has_more: more, next_cursor: more ? String(end) : null };
	};

	function customer(id: string) {
		const plans = subscriptions.filter((plan) => plan.customer_id === id);
		if (plans.length === 0) return null;
		return {
			id,
			products: plans
				.filter((plan) => plan.status === 'active')
				.map((plan) => ({
					id: plan.plan_id,
					status: plan.past_due ? 'past_due' : 'active',
					started_at: plan.started_at,
					canceled_at: plan.canceled_at,
					current_period_end: plan.current_period_end,
					is_add_on: plan.add_on
				})),
			invoices: invoices
				.filter((row) => row.customer_id === id)
				.sort((a, b) => b.created_at - a.created_at)
				.slice(0, 10)
				.map(({ status, total, currency, created_at, plan_ids }) => ({
					status,
					total,
					currency,
					created_at,
					product_ids: plan_ids
				}))
		};
	}

	function rowsOf(resource: Resource, body: ListBody): unknown {
		if (resource === 'subscriptions') {
			const { customer_id: customerId, plan_id: planId, statuses = ['active', 'scheduled'] } = body;
			return page(
				subscriptions.filter(
					(plan) =>
						(customerId === undefined || plan.customer_id === customerId) &&
						(planId === undefined || plan.plan_id === planId) &&
						statuses.includes(plan.status)
				),
				body
			);
		}
		if (resource === 'invoices') {
			return page(
				invoices.filter((row) => row.customer_id === body.customer_id),
				body
			);
		}
		const { start_date: start = '', end_date: end = '' } = body.range ?? {};
		return {
			list: charges
				.filter(({ timestamp }) => timestamp >= start && timestamp < end)
				.sort((a, b) => b.timestamp.localeCompare(a.timestamp))
				.slice(0, body.limit)
		};
	}

	const answer = async (input: RequestInfo | URL, init: RequestInit = {}) => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		const [, resource, customerId] = /^\/v1\/(\w+)(?:\/([^/]+)|\.\w+)$/.exec(url.pathname) ?? [];
		if (url.host !== 'api.useautumn.com' || !resource) throw new Error(`Unmodelled request ${url}`);
		const body = typeof init.body === 'string' ? (JSON.parse(init.body) as ListBody) : null;
		const version = new Headers(init.headers).get('x-api-version');
		requests.push({ resource: resource as Resource, version, body });
		const outage = outages.get(resource as Resource);
		if (outage !== undefined)
			return Response.json({ message: 'provider text' }, { status: outage });
		const data = body
			? rowsOf(resource as Resource, body)
			: customer(decodeURIComponent(customerId ?? ''));
		return Response.json(data ?? { message: 'not found' }, { status: data ? 200 : 404 });
	};

	return {
		subscriptions,
		invoices,
		charges,
		requests,
		outages,
		/** Answer every request of the code under test. */
		install: () => vi.stubGlobal('fetch', vi.fn(answer)),
		/** The requests for one resource. */
		asked: (resource: Resource) => requests.filter((request) => request.resource === resource)
	};
}
export type Autumn = ReturnType<typeof createAutumn>;
