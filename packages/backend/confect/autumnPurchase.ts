import * as Schema from 'effect/Schema';
import config from '../autumn.config';
import type { ActionCtx } from '../convex/_generated/server';
import { buildTrustedOrigins } from './trustedOrigins';
import { autumn } from './autumn';

const WireCatalog = Schema.Struct({
	plans: Schema.Array(
		Schema.Struct({
			plan_id: Schema.String,
			active: Schema.Boolean,
			auto_enable: Schema.optional(Schema.Boolean),
			archived: Schema.optional(Schema.Boolean),
			items: Schema.optional(
				Schema.Array(
					Schema.Struct({
						feature_id: Schema.String,
						price: Schema.optional(
							Schema.Struct({
								billing_method: Schema.String,
								max_purchase: Schema.optional(Schema.NullOr(Schema.Number))
							})
						)
					})
				)
			)
		})
	)
});

export type PurchaseCatalog = ReadonlyMap<string, ReadonlyMap<string, number>>;

function purchaseCatalogOf(wire: unknown): PurchaseCatalog {
	const { plans } = Schema.decodeUnknownSync(WireCatalog)(wire);
	return new Map(
		plans
			.filter((plan) => plan.active && plan.auto_enable !== true && plan.archived !== true)
			.map((plan) => [
				plan.plan_id,
				new Map(
					(plan.items ?? []).flatMap(({ feature_id, price }) =>
						price?.billing_method === 'prepaid' && typeof price.max_purchase === 'number'
							? [[feature_id, price.max_purchase] as const]
							: []
					)
				)
			])
	);
}

export const purchaseCatalog = purchaseCatalogOf(config);

type PurchaseArgs = {
	readonly productId: string;
	readonly successUrl?: string | undefined;
	readonly options?:
		ReadonlyArray<{ readonly featureId: string; readonly quantity: number }> | undefined;
};

const REFUSALS = {
	invalid_product: 'This product cannot be purchased.',
	invalid_option: 'This option cannot be purchased with this product.',
	invalid_redirect: 'This redirect URL is not allowed.'
} as const;

type PurchaseRefusal = keyof typeof REFUSALS;

type ProviderPurchase = {
	productId: string;
	successUrl: string | undefined;
	options: Array<{ featureId: string; quantity: number }> | undefined;
};

type Decision<Accepted> =
	{ readonly refusal: PurchaseRefusal } | { readonly refusal: null; readonly accepted: Accepted };

const WEB_PROTOCOLS = new Set(['https:', 'http:']);

function parsedUrl(url: string) {
	try {
		return new URL(url);
	} catch {
		return null;
	}
}

function redirectDecision(url: string | undefined): Decision<string | undefined> {
	if (url === undefined) return { refusal: null, accepted: undefined };
	const parsed = parsedUrl(url);
	if (
		parsed === null ||
		!WEB_PROTOCOLS.has(parsed.protocol) ||
		parsed.username !== '' ||
		parsed.password !== '' ||
		!buildTrustedOrigins().includes(parsed.origin)
	) {
		return { refusal: 'invalid_redirect' };
	}
	return { refusal: null, accepted: parsed.href };
}

function purchaseDecision(
	catalog: PurchaseCatalog,
	{ productId, successUrl, options }: PurchaseArgs
): Decision<ProviderPurchase> {
	const prepaid = catalog.get(productId);
	if (!prepaid) return { refusal: 'invalid_product' };
	const requested = options ?? [];
	const featureIds = new Set(requested.map(({ featureId }) => featureId));
	const optionRefused =
		featureIds.size !== requested.length ||
		requested.some(({ featureId, quantity }) => {
			const bound = prepaid.get(featureId);
			return (
				bound === undefined || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > bound
			);
		});
	if (optionRefused) return { refusal: 'invalid_option' };
	const redirect = redirectDecision(successUrl);
	if (redirect.refusal) return redirect;
	return {
		refusal: null,
		accepted: {
			productId,
			successUrl: redirect.accepted,
			options: options?.map(({ featureId, quantity }) => ({ featureId, quantity }))
		}
	};
}

const refused = (code: PurchaseRefusal) => ({
	data: null,
	error: { message: REFUSALS[code], code },
	statusCode: 400
});

async function unlessRefused<Accepted, Result>(
	ctx: ActionCtx,
	decide: () => Decision<Accepted>,
	call: (accepted: Accepted) => Promise<Result>
) {
	await autumn.getAuthParams({ ctx, requireAuth: true });
	const decision = decide();
	return decision.refusal ? refused(decision.refusal) : await call(decision.accepted);
}

export const checkoutPurchase = (ctx: ActionCtx, args: PurchaseArgs, catalog: PurchaseCatalog) =>
	unlessRefused(
		ctx,
		() => purchaseDecision(catalog, args),
		(accepted) => autumn.checkout(ctx, accepted)
	);

export const attachPurchase = (ctx: ActionCtx, args: PurchaseArgs, catalog: PurchaseCatalog) =>
	unlessRefused(
		ctx,
		() => purchaseDecision(catalog, args),
		(accepted) => autumn.attach(ctx, accepted)
	);

export const openBillingPortal = (
	ctx: ActionCtx,
	{ returnUrl }: { readonly returnUrl?: string | undefined }
) =>
	unlessRefused(
		ctx,
		() => redirectDecision(returnUrl),
		(accepted) => autumn.customers.billingPortal(ctx, { returnUrl: accepted })
	);
