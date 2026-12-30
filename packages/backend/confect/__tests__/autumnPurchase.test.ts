// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest } from 'convex-test';
import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, components } from '../../convex/_generated/api';
import schema from '../../convex/schema';
import authSchema from '../../convex-components/betterAuth/schema';
import { attachPurchase, checkoutPurchase, type PurchaseCatalog } from '../autumnPurchase';
import { convexModules, preloadModules } from '../convexTest.modules';
import { signInAs } from '../sessions.fixtures';

const betterAuthModules = await preloadModules(
	import.meta.glob('../../convex-components/betterAuth/**/*.ts')
);

const SITE = 'https://example.test';
const SUCCESS_URL = `${SITE}/app/community-chat?upgraded=true`;
const CHECKOUT_URL = 'https://checkout.stripe.com/c/pay/cs_test';

const harness = () => {
	const t = convexTest(schema, convexModules);
	t.registerComponent('betterAuth', authSchema, betterAuthModules);
	return t;
};
type Harness = ReturnType<typeof harness>;

async function signIn(t: Harness) {
	const now = Date.now();
	const user = (await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'user',
			data: {
				name: 'Ada',
				email: 'ada@example.test',
				emailVerified: true,
				role: 'user',
				createdAt: now,
				updatedAt: now
			}
		}
	})) as { _id: string };
	const session = (await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: 'session',
			data: {
				userId: user._id,
				token: crypto.randomUUID(),
				expiresAt: now + 60_000,
				createdAt: now,
				updatedAt: now
			}
		}
	})) as { _id: string };
	return {
		userId: user._id,
		caller: t.withIdentity({ subject: user._id, sessionId: session._id })
	};
}

let provider: ReturnType<typeof vi.fn<typeof fetch>>;

function providerRequests() {
	return provider.mock.calls.map(([url, init]) => ({
		url: String(url),
		body: JSON.parse(String(init?.body))
	}));
}

beforeEach(() => {
	vi.stubEnv('SITE_URL', SITE);
	vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret-test-secret-test-secret');
	vi.stubEnv('AUTUMN_SECRET_KEY', 'configured-autumn-key');
	provider = vi.fn<typeof fetch>(async () =>
		Response.json({ url: CHECKOUT_URL, customer_id: 'customer_1' })
	);
	vi.stubGlobal('fetch', provider);
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

describe('checkout and attach arguments', () => {
	it.each([
		['checkoutSessionParams', { discounts: [{ coupon: 'FREE' }] }],
		['invoice', true],
		['reward', 'FREE_FOREVER'],
		['freeTrial', true],
		['entityId', 'entity_1'],
		['customerData', { name: 'Mallory' }],
		['productIds', ['pro']],
		['metadata', {}],
		['forceCheckout', true]
	])('rejects %s before a provider request', async (field, value) => {
		const { caller } = await signIn(harness());
		for (const action of [api.autumn.checkout, api.autumn.attach]) {
			await expect(
				caller.action(action, { productId: 'pro', successUrl: SUCCESS_URL, [field]: value })
			).rejects.toThrow(`Unexpected field \`${field}\``);
		}
		expect(provider).not.toHaveBeenCalled();
	});

	it.each([
		['the auto-enabled free plan', { productId: 'free' }, 'invalid_product'],
		['an unknown product', { productId: 'enterprise' }, 'invalid_product'],
		[
			'an unknown feature',
			{ productId: 'pro', options: [{ featureId: 'credits', quantity: 1 }] },
			'invalid_option'
		],
		[
			'a feature of the pro plan',
			{ productId: 'pro', options: [{ featureId: 'seats', quantity: 1 }] },
			'invalid_option'
		],
		[
			'an included feature of the pro plan',
			{ productId: 'pro', options: [{ featureId: 'ai_chat_messages', quantity: 1 }] },
			'invalid_option'
		],
		[
			'a foreign success URL',
			{ productId: 'pro', successUrl: 'https://evil.test/' },
			'invalid_redirect'
		],
		['a relative success URL', { productId: 'pro', successUrl: '/app' }, 'invalid_redirect'],
		[
			'a blob URL of the site',
			{ productId: 'pro', successUrl: `blob:${SITE}/proof` },
			'invalid_redirect'
		],
		[
			'a success URL with credentials',
			{ productId: 'pro', successUrl: 'https://ada:secret@example.test/app' },
			'invalid_redirect'
		]
	])('refuses %s with its code', async (_label, args, code) => {
		const { caller } = await signIn(harness());
		for (const action of [api.autumn.checkout, api.autumn.attach]) {
			await expect(caller.action(action, args)).resolves.toEqual({
				data: null,
				error: { message: expect.any(String), code },
				statusCode: 400
			});
		}
		expect(provider).not.toHaveBeenCalled();
	});

	it.each([
		['checkout', api.autumn.checkout, 'https://api.useautumn.com/v1/checkout'],
		['attach', api.autumn.attach, 'https://api.useautumn.com/v1/attach']
	])(
		'sends %s only the first-party fields and the signed-in customer',
		async (_name, action, url) => {
			const { userId, caller } = await signIn(harness());

			const result = await caller.action(action, {
				productId: 'pro',
				successUrl: SUCCESS_URL,
				options: []
			});

			expect(result).toEqual({
				data: { url: CHECKOUT_URL, customer_id: 'customer_1' },
				error: null,
				statusCode: 200
			});
			expect(providerRequests()).toEqual([
				{
					url,
					body: {
						product_id: 'pro',
						success_url: SUCCESS_URL,
						options: [],
						customer_id: userId,
						customer_data: { name: 'Ada', email: 'ada@example.test' }
					}
				}
			]);
		}
	);
});

describe('redirect spelling', () => {
	it.each([
		['checkout', api.autumn.checkout],
		['attach', api.autumn.attach]
	])('sends %s the parsed success URL', async (_name, action) => {
		const { caller } = await signIn(harness());

		await caller.action(action, {
			productId: 'pro',
			successUrl: 'https://example.test\\@evil.test/redirect'
		});

		expect(providerRequests().map(({ body }) => body.success_url)).toEqual([
			'https://example.test/@evil.test/redirect'
		]);
	});

	it('sends billingPortal the parsed return URL', async () => {
		const { caller } = await signIn(harness());

		await caller.action(api.autumn.billingPortal, {
			returnUrl: 'https://EXAMPLE.test\\@evil.test/redirect'
		});

		expect(providerRequests().map(({ body }) => body.return_url)).toEqual([
			'https://example.test/@evil.test/redirect'
		]);
	});
});

describe('prepaid options against a catalog that sells them', () => {
	const catalog: PurchaseCatalog = new Map([['team', new Map([['seats', 20]])]]);

	it.each([
		['checkout', checkoutPurchase, 'https://api.useautumn.com/v1/checkout'],
		['attach', attachPurchase, 'https://api.useautumn.com/v1/attach']
	])('sends %s the bounded quantity', async (_name, purchase, url) => {
		const { userId, caller } = await signIn(harness());

		await caller.action(async (ctx) =>
			purchase(
				ctx,
				{
					productId: 'team',
					successUrl: SUCCESS_URL,
					options: [{ featureId: 'seats', quantity: 20 }]
				},
				catalog
			)
		);

		expect(providerRequests()).toEqual([
			{
				url,
				body: {
					product_id: 'team',
					success_url: SUCCESS_URL,
					options: [{ feature_id: 'seats', quantity: 20 }],
					customer_id: userId,
					customer_data: { name: 'Ada', email: 'ada@example.test' }
				}
			}
		]);
	});

	it.each([
		['zero', 0],
		['a fraction', 1.5],
		['one above the bound', 21]
	])('refuses %s', async (_label, quantity) => {
		const { caller } = await signIn(harness());
		const args = { productId: 'team', options: [{ featureId: 'seats', quantity }] };

		for (const purchase of [checkoutPurchase, attachPurchase]) {
			await expect(caller.action(async (ctx) => purchase(ctx, args, catalog))).resolves.toEqual({
				data: null,
				error: { message: expect.any(String), code: 'invalid_option' },
				statusCode: 400
			});
		}
		expect(provider).not.toHaveBeenCalled();
	});

	it('refuses a quantity beyond exact integers under a bound of the same size', async () => {
		const { caller } = await signIn(harness());
		const unbounded: PurchaseCatalog = new Map([['team', new Map([['seats', 2 ** 53]])]]);
		const args = { productId: 'team', options: [{ featureId: 'seats', quantity: 2 ** 53 }] };

		await expect(
			caller.action(async (ctx) => checkoutPurchase(ctx, args, unbounded))
		).resolves.toMatchObject({ error: { code: 'invalid_option' } });
		expect(provider).not.toHaveBeenCalled();
	});

	it('refuses a feature named twice', async () => {
		const { caller } = await signIn(harness());
		const options = [
			{ featureId: 'seats', quantity: 10 },
			{ featureId: 'seats', quantity: 10 }
		];

		await expect(
			caller.action(async (ctx) => checkoutPurchase(ctx, { productId: 'team', options }, catalog))
		).resolves.toMatchObject({ error: { code: 'invalid_option' } });
		expect(provider).not.toHaveBeenCalled();
	});
});

describe('billingPortal', () => {
	it.each([
		['with a trusted return URL', { returnUrl: `${SITE}/app` }, `${SITE}/app`],
		['without a return URL', {}, undefined]
	])('reaches the provider %s', async (_label, args, returnUrl) => {
		const { userId, caller } = await signIn(harness());

		await caller.action(api.autumn.billingPortal, args);

		expect(providerRequests()).toEqual([
			{
				url: `https://api.useautumn.com/v1/customers/${userId}/billing_portal`,
				body: returnUrl === undefined ? {} : { return_url: returnUrl }
			}
		]);
	});

	it.each([
		['a foreign return URL', 'https://evil.test/'],
		['a blob URL of the site', `blob:${SITE}/proof`]
	])('refuses %s', async (_label, returnUrl) => {
		const { caller } = await signIn(harness());

		await expect(caller.action(api.autumn.billingPortal, { returnUrl })).resolves.toEqual({
			data: null,
			error: { message: expect.any(String), code: 'invalid_redirect' },
			statusCode: 400
		});
		expect(provider).not.toHaveBeenCalled();
	});
});

const PROVIDER_CUSTOMER = {
	id: 'customer_1',
	created_at: 1,
	name: 'Ada',
	email: 'ada@example.test',
	fingerprint: null,
	stripe_id: 'cus_1',
	env: 'live',
	metadata: { note: 'internal' },
	send_email_receipts: true,
	billing_controls: {},
	products: [
		{
			id: 'pro',
			name: 'Pro',
			group: null,
			status: 'active',
			started_at: 1,
			canceled_at: null,
			version: 1,
			subscription_ids: ['sub_1'],
			is_add_on: false,
			is_default: false,
			items: [{ type: 'price', price: 10 }]
		}
	],
	features: {
		ai_chat_messages: {
			id: 'ai_chat_messages',
			name: 'AI chat messages',
			type: 'single_use',
			unlimited: false,
			next_reset_at: 2,
			balance: 7,
			usage: 23,
			included_usage: 30
		},
		messages: {
			id: 'messages',
			name: 'Messages',
			type: 'single_use',
			unlimited: true,
			balance: null,
			included_usage: 'inf'
		}
	}
};

describe('the customer the browser reads', () => {
	it.each([
		['the server', {}],
		['the browser', { errorOnNotFound: false }]
	])('has plans and balances for the arguments of %s', async (_label, args) => {
		provider.mockImplementation(async () => Response.json(PROVIDER_CUSTOMER));
		const { userId, caller } = await signIn(harness());

		await expect(caller.action(api.autumn.createCustomer, args)).resolves.toEqual({
			data: {
				products: [{ id: 'pro', status: 'active' }],
				features: {
					ai_chat_messages: { balance: 7, usage: 23, included_usage: 30 },
					messages: { balance: null, included_usage: 'inf' }
				}
			},
			error: null,
			statusCode: 200
		});
		expect(providerRequests()).toEqual([
			{
				url: 'https://api.useautumn.com/v1/customers?',
				body: { id: userId, name: 'Ada', email: 'ada@example.test' }
			}
		]);
	});

	it('takes no expand argument', async () => {
		const { caller } = await signIn(harness());
		const args = { errorOnNotFound: false, expand: ['invoices'] };

		await expect(caller.action(api.autumn.createCustomer, args)).rejects.toThrow(
			'Unexpected field `expand`'
		);
		expect(provider).not.toHaveBeenCalled();
	});

	it('is empty for a visitor on the pricing page', async () => {
		const { caller } = await signInAs(harness(), 'visitor');

		await expect(
			caller.action(api.autumn.createCustomer, { errorOnNotFound: false })
		).resolves.toEqual({ data: null, error: null, statusCode: 202 });
		expect(provider).not.toHaveBeenCalled();
	});

	it('answers a provider failure with its message and code', async () => {
		provider.mockImplementation(async () =>
			Response.json({ message: 'Try later', code: 'rate_limited' }, { status: 429 })
		);
		const { caller } = await signIn(harness());

		await expect(caller.action(api.autumn.createCustomer, {})).resolves.toEqual({
			data: null,
			error: { message: 'Try later', code: 'rate_limited' },
			statusCode: 429
		});
	});
});

describe('without a session', () => {
	it.each([
		['checkout', (t: Harness) => t.action(api.autumn.checkout, { productId: 'pro' })],
		['attach', (t: Harness) => t.action(api.autumn.attach, { productId: 'free' })],
		[
			'billingPortal',
			(t: Harness) => t.action(api.autumn.billingPortal, { returnUrl: 'https://evil.test/' })
		],
		[
			'createCustomer',
			(t: Harness) => t.action(api.autumn.createCustomer, { errorOnNotFound: false })
		]
	])('%s throws Unauthenticated before a provider request', async (_name, send) => {
		const call = send(harness());

		await expect(call).rejects.toBeInstanceOf(ConvexError);
		await expect(call).rejects.toMatchObject({ data: 'Unauthenticated' });
		expect(provider).not.toHaveBeenCalled();
	});

	type Caller = Awaited<ReturnType<typeof signInAs>>['caller'];
	it.each([
		[
			'checkout',
			(caller: Caller) =>
				caller.action(api.autumn.checkout, { productId: 'pro', successUrl: SUCCESS_URL })
		],
		[
			'attach',
			(caller: Caller) =>
				caller.action(api.autumn.attach, { productId: 'pro', successUrl: SUCCESS_URL })
		],
		[
			'billingPortal',
			(caller: Caller) => caller.action(api.autumn.billingPortal, { returnUrl: `${SITE}/app` })
		],
		['createCustomer', (caller: Caller) => caller.action(api.autumn.createCustomer, {})]
	])('%s refuses a visitor session before a provider request', async (_name, send) => {
		const { caller } = await signInAs(harness(), 'visitor');

		await expect(send(caller)).rejects.toThrow('No customer identifier found');
		expect(provider).not.toHaveBeenCalled();
	});

	it('throws Unauthenticated before it reads a malformed site URL', async () => {
		vi.stubEnv('SITE_URL', 'not a url');

		await expect(
			harness().action(api.autumn.billingPortal, { returnUrl: `${SITE}/app` })
		).rejects.toMatchObject({ data: 'Unauthenticated' });
		expect(provider).not.toHaveBeenCalled();
	});

	it('throws the billing configuration error first, as before', async () => {
		vi.stubEnv('AUTUMN_SECRET_KEY', 'am_sk_local_e2e_dummy');

		await expect(harness().action(api.autumn.checkout, { productId: 'pro' })).rejects.toThrow(
			'[capability] billing is misconfigured'
		);
		expect(provider).not.toHaveBeenCalled();
	});
});
