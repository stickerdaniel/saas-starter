import { LEGAL_CONFIG } from '@repo/product-config/src/config/legal.ts';
import contactTemplate from './legal/contact.md?legal-document';
import { createLegalDocument } from './legal-template';

export const contactDocument = createLegalDocument('Contact', contactTemplate, {
	BRAND_NAME: LEGAL_CONFIG.brandName
});
