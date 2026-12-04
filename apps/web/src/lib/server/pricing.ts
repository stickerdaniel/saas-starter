import type { Plan } from 'atmn';
import * as v from 'valibot';
import catalog from '@repo/backend/autumn.config.ts';
import { DEFAULT_LANGUAGE, isSupportedLanguage } from '@repo/product-config/src/i18n/languages.ts';

const BASE_CURRENCY = 'USD';
export const COMMUNITY_MESSAGES = 'messages';

const OMITTED_BASE_PRICE = { free: 'zero', pro: 'unknown' } as const;
type PublicPlanId = keyof typeof OMITTED_BASE_PRICE;

type Interval = NonNullable<NonNullable<Plan['items']>[number]['reset']>['interval'];
type BillingInterval = NonNullable<Plan['price']>['interval'];

const PERIOD_UNITS = {
	minute: ['minute', 1],
	hour: ['hour', 1],
	day: ['day', 1],
	week: ['week', 1],
	month: ['month', 1],
	quarter: ['month', 3],
	semi_annual: ['month', 6],
	year: ['year', 1]
} as const satisfies Record<Exclude<Interval, 'one_off'>, readonly [string, number]>;

const RESET_INTERVALS = [
	'one_off',
	'minute',
	'hour',
	'day',
	'week',
	'month',
	'quarter',
	'semi_annual',
	'year'
] as const satisfies readonly Interval[];
const BILLING_INTERVALS = [
	'one_off',
	'week',
	'month',
	'quarter',
	'semi_annual',
	'year'
] as const satisfies readonly BillingInterval[];

const WireCatalog = v.object({
	plans: v.array(
		v.object({
			plan_id: v.string(),
			active: v.boolean(),
			archived: v.optional(v.boolean()),
			price: v.nullish(
				v.object({
					amount: v.number(),
					interval: v.picklist(BILLING_INTERVALS),
					interval_count: v.optional(v.number())
				})
			),
			items: v.optional(
				v.array(
					v.object({
						feature_id: v.string(),
						included: v.optional(v.number()),
						unlimited: v.optional(v.boolean()),
						reset: v.optional(
							v.object({
								interval: v.picklist(RESET_INTERVALS),
								interval_count: v.optional(v.number())
							})
						),
						price: v.optional(v.unknown())
					})
				)
			)
		})
	)
});

type WirePlan = v.InferOutput<typeof WireCatalog>['plans'][number];

type PublicPrice =
	| { billing: 'free'; amount: string }
	| { billing: 'recurring'; amount: string; period: string }
	| { billing: 'one_off'; amount: string };

type CommunityMessages =
	{ unlimited: true } | { unlimited: false; included: number; period: string | null };

export interface PublicPlan {
	price: PublicPrice | null;
	communityMessages: CommunityMessages | null;
}

function formatPeriod(locale: string, interval: Interval, count = 1): string | null {
	if (interval === 'one_off') return null;
	const [unit, length] = PERIOD_UNITS[interval];
	const format = new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'long' });
	const total = count * length;
	if (total !== 1) return format.format(total);
	return format
		.formatToParts(total)
		.filter((part) => part.type === 'unit')
		.map((part) => part.value)
		.join('');
}

function publicPrice(plan: WirePlan, planId: PublicPlanId, locale: string): PublicPrice | null {
	const currency = new Intl.NumberFormat(locale, {
		style: 'currency',
		currency: BASE_CURRENCY,
		trailingZeroDisplay: 'stripIfInteger'
	});
	if (!plan.price) {
		const usagePriced =
			plan.items?.some((item) => item.price !== undefined && item.price !== null) ?? false;
		const unknown = plan.price === undefined && OMITTED_BASE_PRICE[planId] === 'unknown';
		return usagePriced || unknown ? null : { billing: 'free', amount: currency.format(0) };
	}
	const amount = currency.format(plan.price.amount);
	const period = formatPeriod(locale, plan.price.interval, plan.price.interval_count);
	return period === null
		? { billing: 'one_off', amount }
		: { billing: 'recurring', amount, period };
}

function communityMessages(plan: WirePlan, locale: string): CommunityMessages | null {
	const item = plan.items?.find((entry) => entry.feature_id === COMMUNITY_MESSAGES);
	if (!item) return null;
	if (item.unlimited) return { unlimited: true };
	return {
		unlimited: false,
		included: item.included ?? 0,
		period: item.reset ? formatPeriod(locale, item.reset.interval, item.reset.interval_count) : null
	};
}

function publicPlan(plans: WirePlan[], planId: PublicPlanId, locale: string): PublicPlan {
	const plan = plans.find((entry) => entry.plan_id === planId && entry.active && !entry.archived);
	if (!plan) throw new Error(`autumn.config.ts has no active ${planId} plan`);
	return {
		price: publicPrice(plan, planId, locale),
		communityMessages: communityMessages(plan, locale)
	};
}

export function publicPricing(language: string | undefined) {
	const locale = isSupportedLanguage(language) ? language : DEFAULT_LANGUAGE;
	const { plans } = v.parse(WireCatalog, catalog);
	return { free: publicPlan(plans, 'free', locale), pro: publicPlan(plans, 'pro', locale) };
}

export type PublicPricing = ReturnType<typeof publicPricing>;
