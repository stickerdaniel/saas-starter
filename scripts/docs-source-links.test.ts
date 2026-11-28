import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { docsCatalog } from '../src/lib/docs/catalog';
import { publishDocs } from '../src/lib/docs/engine';
import { repositoryDocs } from '../src/lib/docs/source.server';

const checkout = path.resolve(import.meta.dirname, '..');

describe('the starter catalog', () => {
	it('links only to source files that exist, a directory with a trailing slash and a file without', () => {
		const docs = publishDocs(docsCatalog, repositoryDocs, docsCatalog.site);
		for (const file of docs?.sourceFiles ?? []) {
			const target = path.join(checkout, file);
			expect(existsSync(target), file).toBe(true);
			expect(statSync(target).isDirectory(), file).toBe(file.endsWith('/'));
		}
	});
});
