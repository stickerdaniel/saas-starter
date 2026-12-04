import { LEGAL_CONFIG } from '@repo/product-config/src/config/legal.ts';
import { markdownText } from '#lib/markdown/literals.js';
import type { MarketingMarkdownDocument } from '#lib/markdown/types.js';
import { publicPricing, type PublicPlan } from '#lib/server/pricing.js';

function priceBullets({ price }: PublicPlan) {
	if (!price) return [];
	switch (price.billing) {
		case 'free':
			return [markdownText`Price: ${price.amount}`];
		case 'one_off':
			return [markdownText`Price: ${price.amount} one-time`];
		case 'recurring':
			return [markdownText`Price: ${price.amount} per ${price.period}`];
	}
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
	description: markdownText`Review the public pricing structure for the ${LEGAL_CONFIG.brandName} template, including the free, pro, and enterprise tiers shown on the marketing site.`,
	get sections() {
		const { free, pro } = publicPricing('en');
		return [
			{
				heading: 'Pricing summary',
				paragraphs: [
					'The starter exposes three public pricing tiers: Free, Pro, and Enterprise.',
					'The pricing page includes interactive billing actions in the HTML experience, but the markdown representation is intentionally descriptive and excludes live billing behavior.'
				]
			},
			{
				heading: 'Free tier',
				bullets: [
					...priceBullets(free),
					...communityMessagesBullets(free),
					'Full source code access',
					'All features included',
					'MIT License'
				]
			},
			{
				heading: 'Pro tier',
				bullets: [
					...priceBullets(pro),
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
		];
	}
};
