import { building } from '$app/env';
import { SITE_CONFIG } from '@repo/product-config/src/config/site.ts';
import { docsCatalog } from './catalog';
import { publishDocs, type PublishedDocs } from './engine';
import { repositoryDocs } from './source.server';

let published: PublishedDocs | null | undefined;

export function publishedDocs(): PublishedDocs | null {
	if (published === undefined)
		published = publishDocs(docsCatalog, repositoryDocs, SITE_CONFIG.githubSlug);
	return published;
}

if (building) publishedDocs();
