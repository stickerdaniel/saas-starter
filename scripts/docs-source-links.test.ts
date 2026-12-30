import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SITE_CONFIG } from '../packages/product-config/src/config/site';
import { publishDocs } from '../apps/web/src/lib/docs/engine';
import { repositoryDocs } from '../apps/web/src/lib/docs/source.server';
import { STARTER_PAGES } from '../apps/web/src/lib/docs/starter-pages';
import { inPathSets } from '../packages/tooling/src/path-sets';
import { SETUP_LAYOUTS } from './template-setup';

const checkout = path.resolve(import.meta.dirname, '..');
const starterDocs = publishDocs({ pages: STARTER_PAGES }, repositoryDocs, SITE_CONFIG.githubSlug)!;

describe('the starter pages', () => {
	it('link only to source files that exist, a directory with a trailing slash and a file without', () => {
		expect(starterDocs.sourceFiles.length).toBeGreaterThan(0);
		for (const file of starterDocs.sourceFiles) {
			const target = path.join(checkout, file);
			expect(existsSync(target), file).toBe(true);
			expect(statSync(target).isDirectory(), file).toBe(file.endsWith('/'));
		}
	});

	it('link only to source files and directories that a project created without tests keeps', () => {
		const { creator, tree } = SETUP_LAYOUTS[4];
		const removed = (file: string) =>
			inPathSets(tree, file, ['tests']) ||
			file === creator.workflow ||
			file === creator.releaseWorkflow ||
			file.startsWith(`${creator.package}/`);
		const filesBelow = (directory: string) =>
			readdirSync(path.join(checkout, directory), { recursive: true, withFileTypes: true })
				.filter((entry) => entry.isFile())
				.map((entry) =>
					path.relative(checkout, path.join(entry.parentPath, entry.name)).split(path.sep).join('/')
				);

		for (const target of starterDocs.sourceFiles) {
			const files = target.endsWith('/') ? filesBelow(target.slice(0, -1)) : [target];
			expect(
				files.some((file) => !removed(file)),
				target
			).toBe(true);
		}
	});
});
