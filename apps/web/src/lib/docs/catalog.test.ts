import { readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { STARTER_PAGES, UNPUBLISHED_DOCS } from './starter-pages';

const markdownFiles = readdirSync(path.resolve(import.meta.dirname, '../../../../../docs'), {
	recursive: true,
	encoding: 'utf8'
})
	.filter((file) => file.endsWith('.md'))
	.map((file) => `docs/${file.split('\\').join('/')}`);

describe('the starter catalog', () => {
	it('names every Markdown file under docs/ in exactly one of its two lists', () => {
		const listed = [...STARTER_PAGES.map((page) => page.source), ...UNPUBLISHED_DOCS];
		expect(listed.toSorted()).toEqual(markdownFiles.toSorted());
	});
});
