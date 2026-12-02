import { LEGAL_CONFIG } from '#lib/config/legal.js';
import { markdownText } from '#lib/markdown/literals.js';
import type { MarketingMarkdownDocument } from '#lib/markdown/types.js';
import { publicPricing, type PublicPlan } from '#lib/server/pricing.js';

const { free, pro } = publicPricing('en');

function priceBullet(plan: PublicPlan) {
	return plan.billingPeriod
		? markdownText`Price: ${plan.price} per ${plan.billingPeriod}`
		: markdownText`Price: ${plan.price}`;
}

function communityMessagesBullets(plan: PublicPlan) {
	const messages = plan.communityMessages;
	if (!messages) return [];
	if (messages.unlimited) return ['Unlimited community messages'];
	const allowance = `${messages.included} community ${messages.included === 1 ? 'message' : 'messages'}`;
	return [
		messages.period ? markdownText`${allowance} per ${messages.period}` : markdownText`${allowance}`
	];
}

export const marketingMarkdown: MarketingMarkdownDocument = {
	title: 'Pricing',
	description: markdownText`Review the public pricing structure for the ${LEGAL_CONFIG.brandName} template, including the ${free.name}, ${pro.name}, and Enterprise tiers shown on the marketing site.`,
	sections: [
		{
			heading: 'Pricing summary',
			paragraphs: [
				markdownText`The starter exposes three public pricing tiers: ${free.name}, ${pro.name}, and Enterprise.`,
				'The pricing page includes interactive billing actions in the HTML experience, but the markdown representation is intentionally descriptive and excludes live billing behavior.'
			]
		},
		{
			heading: markdownText`${free.name} tier`,
			bullets: [
				priceBullet(free),
				...communityMessagesBullets(free),
				'Full source code access',
				'All features included',
				'MIT License'
			]
		},
		{
			heading: markdownText`${pro.name} tier`,
			bullets: [
				priceBullet(pro),
				...communityMessagesBullets(pro),
				'Full source code access',
				'All features included',
				'Priority support'
			]
		},
		{
			heading: 'Enterprise tier',
			bullets: [
				'Custom pricing',
				'Custom message limits',
				'Dedicated account manager',
				'SLA guarantees',
				'Advanced security features'
			]
		},
		{
			heading: 'Billing note',
			paragraphs: [
				'The browser version of this page can trigger authentication-aware checkout and billing portal flows. The markdown version exists only to describe the plans and product packaging for agent consumption.'
			]
		}
	]
};
