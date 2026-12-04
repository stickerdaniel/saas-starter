import { LEGAL_CONFIG } from '@repo/product-config/src/config/legal.ts';

/** The first word of the operator name; About introduces the maintainer by it. */
export const operatorFirstName = LEGAL_CONFIG.operatorName.trim().replace(/\s.*/s, '');
