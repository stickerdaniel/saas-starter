import * as Schema from 'effect/Schema';
import config from '../autumn.config';
import type { ActionCtx } from '../convex/_generated/server';
import { buildTrustedOrigins } from './authServer';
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

function originOf(url: string) {
	try {
		return new URL(url).origin;
	} catch {
		return null;
	}
}

function redirectRefusal(
	trustedOrigins: readonly string[],
	url: string | undefined
): PurchaseRefusal | null {
	if (url === undefined) return null;
	const origin = originOf(url);
	return origin !== null && trustedOrigins.includes(origin) ? null : 'invalid_redirect';
}

function purchaseRefusal(
	catalog: PurchaseCatalog,
	trustedOrigins: readonly string[],
	{ productId, successUrl, options = [] }: PurchaseArgs
): PurchaseRefusal | null {
	const prepaid = catalog.get(productId);
	if (!prepaid) return 'invalid_product';
	const featureIds = new Set(options.map(({ featureId }) => featureId));
	const optionRefused =
		featureIds.size !== options.length ||
		options.some(({ featureId, quantity }) => {
			const bound = prepaid.get(featureId);
			return bound === undefined || !Number.isInteger(quantity) || quantity < 1 || quantity > bound;
		});
	if (optionRefused) return 'invalid_option';
	return redirectRefusal(trustedOrigins, successUrl);
}

const refused = (code: PurchaseRefusal) => ({
	data: null,
	error: { message: REFUSALS[code], code },
	statusCode: 400
});

const allowlisted = ({ productId, successUrl, options }: PurchaseArgs) => ({
	productId,
	successUrl,
	options: options?.map(({ featureId, quantity }) => ({ featureId, quantity }))
});

async function unlessRefused<Result>(
	ctx: ActionCtx,
	refusal: PurchaseRefusal | null,
	call: () => Promise<Result>
) {
	await autumn.getAuthParams({ ctx });
	return refusal ? refused(refusal) : await call();
}

export const checkoutPurchase = (ctx: ActionCtx, args: PurchaseArgs, catalog: PurchaseCatalog) =>
	unlessRefused(ctx, purchaseRefusal(catalog, buildTrustedOrigins(), args), () =>
		autumn.checkout(ctx, allowlisted(args))
	);

export const attachPurchase = (ctx: ActionCtx, args: PurchaseArgs, catalog: PurchaseCatalog) =>
	unlessRefused(ctx, purchaseRefusal(catalog, buildTrustedOrigins(), args), () =>
		autumn.attach(ctx, allowlisted(args))
	);

export const openBillingPortal = (
	ctx: ActionCtx,
	{ returnUrl }: { readonly returnUrl?: string | undefined }
) =>
	unlessRefused(ctx, redirectRefusal(buildTrustedOrigins(), returnUrl), () =>
		autumn.customers.billingPortal(ctx, { returnUrl })
	);
