import { error } from '@sveltejs/kit';
import { DEFAULT_LANGUAGE } from '@repo/product-config/src/i18n/languages.ts';
import { docsPageView } from '#lib/docs/engine.js';
import { publishedDocs } from '#lib/docs/site.server.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ params }) => {
	const docs = publishedDocs();
	const page = docs && docsPageView(docs, params.slug, params.lang ?? DEFAULT_LANGUAGE);
	if (!page) error(404, 'Not found');
	return { page };
};
