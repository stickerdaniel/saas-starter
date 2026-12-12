import { LEGAL_CONFIG } from '@repo/product-config/src/config/legal.ts';
import en from '@repo/product-config/src/i18n/en.json';
import { gettingStartedPath } from '#lib/docs/publication.js';
import { markdownText } from '#lib/markdown/literals.js';
import { authPageURL } from '#lib/utils/url.js';
import type { MarketingMarkdownDocument } from '#lib/markdown/types.js';

const liveChat = {
	label: en.hero.cta_live_chat,
	href: authPageURL('/en/signup', '/en/app/community-chat'),
	description: 'Create an account and open the community chat'
};

export const marketingMarkdown: MarketingMarkdownDocument = {
	title: 'Built for the Day After Launch',
	description:
		'An open-source SvelteKit and Convex template for building your SaaS and running it after launch.',
	sections: [
		{
			heading: 'What this starter is',
			paragraphs: [
				markdownText`${LEGAL_CONFIG.brandName} is an open-source SaaS template built on SvelteKit, Convex, Better Auth, Autumn, and Resend. Besides sign-in and billing, it ships the feedback loop with the first customers.`,
				'Features only move into the starter once a product uses them in production, and each product can pull the fixes made here through a reviewed upstream sync.'
			]
		},
		{
			heading: 'The feedback loop after launch',
			bullets: [
				'Launch: pushes deploy, and pull requests get previews. Analytics, error tracking and admin metrics are wired in before the first user.',
				'Talk to users: new users get a personal welcome email from you, and replies reach your inbox. The support AI answers and hands you threads that need a human.',
				'Learn what they do: you get an email when a customer first pays, with what they did before paying.',
				'Fix it and tell them: after a production fix, an agent can find who the evidence shows was hit and draft one email for you to approve.',
				'Also included: plan limits with an upgrade path, and markdown versions of every marketing page plus /llms.txt for AI agents.'
			]
		},
		{
			heading: 'Built on',
			links: [
				{
					label: 'Svelte 5',
					href: 'https://svelte.dev',
					description: 'Server-rendered pages, with markdown answers for AI agents'
				},
				{
					label: 'Convex',
					href: 'https://convex.dev',
					description: 'Data, background jobs, and live updates in one typed backend'
				},
				{
					label: 'Better Auth',
					href: 'https://www.better-auth.com/',
					description: 'Email and password, passkeys, and OAuth, stored in your own database'
				},
				{
					label: 'Autumn',
					href: 'https://useautumn.com/',
					description: 'Plans, Stripe checkout, and usage limits with an upgrade path'
				},
				{
					label: 'Tolgee',
					href: 'https://tolgee.io',
					description: 'Four languages, with translations kept in the repository'
				},
				{
					label: 'PostHog',
					href: 'https://posthog.com/',
					description: 'Product analytics that loads only after consent'
				},
				{
					label: 'Resend',
					href: 'https://resend.com',
					description: 'Welcome, verification, and incident emails'
				}
			]
		},
		{
			heading: 'Calls to action',
			paragraphs: [
				gettingStartedPath
					? 'The primary action opens the Getting started docs. The secondary action opens sign-up and continues to the community chat.'
					: 'The primary action opens sign-up and continues to the community chat.'
			],
			links: gettingStartedPath
				? [
						{
							label: en.hero.cta,
							href: `/en${gettingStartedPath}`,
							description: 'Create, run and rebrand a project'
						},
						liveChat
					]
				: [liveChat]
		}
	]
};
