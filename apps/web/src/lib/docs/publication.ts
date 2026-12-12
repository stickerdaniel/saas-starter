import { docsCatalog } from './catalog';
import type { DocsCatalog } from './types';

export function isPublished(catalog: DocsCatalog): boolean {
	return catalog.pages.length > 0;
}

/** Whether this deployment publishes its docs catalog. Server and browser code read the same value. */
export const docsPublished = isPublished(docsCatalog);

export function gettingStartedPathOf(catalog: DocsCatalog) {
	return catalog.pages.some(({ slug }) => slug === 'getting-started')
		? '/docs/getting-started'
		: undefined;
}

export const gettingStartedPath = gettingStartedPathOf(docsCatalog);
