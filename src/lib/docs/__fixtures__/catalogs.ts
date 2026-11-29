import type { DocsCatalog, DocsPageEntry } from '../types';

const pages: readonly DocsPageEntry[] = [
	{ source: 'src/lib/docs/__fixtures__/docs/guide.md', slug: '', section: 'Guides' },
	{
		source: 'src/lib/docs/__fixtures__/docs/reference/code.md',
		slug: 'reference/code',
		section: 'Reference'
	}
];

export const publishedCatalog: DocsCatalog = { pages };

export const emptyCatalog: DocsCatalog = { pages: [] };
