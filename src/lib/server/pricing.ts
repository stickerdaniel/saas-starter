import type { Plan } from 'atmn';
import { baseCurrency, messages, plans } from '../../../autumn.config';
import { DEFAULT_LANGUAGE, isSupportedLanguage } from '#lib/i18n/languages.js';

type Interval = NonNullable<NonNullable<Plan['items']>[number]['reset']>['interval'];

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

type CommunityMessages =
	{ unlimited: true } | { unlimited: false; included: number; period: string | null };

export interface PublicPlan {
	name: string;
	price: string;
	billingPeriod: string | null;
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

function communityMessages(plan: Plan, locale: string): CommunityMessages | null {
	const item = plan.items?.find((entry) => entry.featureId === messages.featureId);
	if (!item) return null;
	if (item.unlimited) return { unlimited: true };
	return {
		unlimited: false,
		included: item.included ?? 0,
		period: item.reset ? formatPeriod(locale, item.reset.interval, item.reset.intervalCount) : null
	};
}

function publicPlan(planId: string, locale: string): PublicPlan {
	const plan = plans.find((entry) => entry.planId === planId && entry.active && !entry.archived);
	if (!plan) throw new Error(`autumn.config.ts has no active ${planId} plan`);
	const amount = new Intl.NumberFormat(locale, {
		style: 'currency',
		currency: baseCurrency,
		trailingZeroDisplay: 'stripIfInteger'
	});
	return {
		name: plan.name,
		price: amount.format(plan.price?.amount ?? 0),
		billingPeriod: plan.price
			? formatPeriod(locale, plan.price.interval, plan.price.intervalCount)
			: null,
		communityMessages: communityMessages(plan, locale)
	};
}

export function publicPricing(language: string | undefined) {
	const locale = isSupportedLanguage(language) ? language : DEFAULT_LANGUAGE;
	return { free: publicPlan('free', locale), pro: publicPlan('pro', locale) };
}

export type PublicPricing = ReturnType<typeof publicPricing>;
