import { SITE_CONFIG } from '@repo/product-config/src/config/site.ts';
import { docsCatalog } from './catalog';
import { publishDocs } from './engine';
import { repositoryDocs } from './source.server';

export const publishedDocs = publishDocs(docsCatalog, repositoryDocs, SITE_CONFIG.githubSlug);
