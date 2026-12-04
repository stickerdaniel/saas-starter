import {
	LEGAL_CONFIG,
	formatPostalAddress,
	getObfuscatedLegalEmailAddress
} from '@repo/product-config/src/config/legal.ts';
import { LEGAL_CONTENT_DATES } from '#lib/content/legal-content-dates.js';
import { formatLegalContentDate } from '#lib/content/legal-metadata.js';
import { markdownText } from '#lib/markdown/literals.js';
import type { MarketingMarkdownDocument } from '#lib/markdown/types.js';

export const marketingMarkdown: MarketingMarkdownDocument = {
	title: 'Impressum',
	description: markdownText`Provider identification and contact details for ${LEGAL_CONFIG.brandName}.`,
	sections: [
		{
			heading: 'Impressum',
			paragraphs: [
				markdownText`Last Updated: ${formatLegalContentDate(LEGAL_CONTENT_DATES.impressum)}`,
				'Information pursuant to Section 5 DDG.',
				markdownText`Provider: ${LEGAL_CONFIG.operatorName}`,
				markdownText`Address: ${formatPostalAddress(LEGAL_CONFIG.address)}`,
				markdownText`Email: ${getObfuscatedLegalEmailAddress()}`
			]
		}
	]
};
