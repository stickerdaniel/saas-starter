import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	exportProblems,
	packageSpecifiers,
	readPackageImports,
	type PackageImport,
	type WorkspacePackage
} from './workspace-exports.ts';

const exports = {
	'./src/button.ts': './src/button.ts',
	'./testing/src/catalog.ts': './src/catalog.ts'
};
const ui = (entries: Record<string, unknown> = exports): WorkspacePackage => ({
	root: 'packages/ui/',
	name: '@repo/ui',
	exports: entries
});
const files = new Set(['packages/ui/src/button.ts', 'packages/ui/src/catalog.ts']);
const exists = (path: string) => files.has(path);

const appImport = (specifier: string): PackageImport => ({
	file: 'apps/web/src/page.ts',
	specifier,
	suite: false
});
const appTest = (specifier: string): PackageImport => ({
	file: 'apps/web/src/page.test.ts',
	specifier,
	suite: true
});
const imported = [appImport('@repo/ui/src/button.ts'), appTest('@repo/ui/testing/src/catalog.ts')];

describe('exportProblems', () => {
	it('passes an API entry that app code imports and a testing entry that a test imports', () => {
		expect(exportProblems([ui()], imported, exists)).toEqual([]);
	});

	it('fails an entry that no file of another workspace imports', () => {
		expect(
			exportProblems(
				[ui()],
				[
					appTest('@repo/ui/testing/src/catalog.ts'),
					{ file: 'packages/ui/src/menu.ts', specifier: '@repo/ui/src/button.ts', suite: false }
				],
				exists
			)
		).toEqual(['@repo/ui exports ./src/button.ts, which no file of another workspace imports']);
	});

	it('fails an API entry whose importers are all suite files', () => {
		expect(
			exportProblems(
				[ui()],
				[appTest('@repo/ui/src/button.ts'), appTest('@repo/ui/testing/src/catalog.ts')],
				exists
			)
		).toEqual([
			'@repo/ui exports ./src/button.ts for suite files alone (apps/web/src/page.test.ts); it belongs under ./testing/'
		]);
	});

	it('gives an import to the exact entry before a pattern, as Bun and Node do', () => {
		const patterned = ui({ './*': './*', ...exports });
		const withPattern = (path: string) => exists(path) || path === 'packages/ui/*';
		expect(
			exportProblems([patterned], [...imported, appImport('@repo/ui/other.ts')], withPattern)
		).toEqual([]);
	});

	it('fails an entry whose value is null, an array or nested conditions, which it does not read', () => {
		expect(
			exportProblems(
				[
					ui({
						...exports,
						'./src/button.ts': null,
						'./src/a.ts': ['./src/a.ts'],
						'./src/b.ts': { import: { default: './src/b.ts' } }
					})
				],
				[...imported, appImport('@repo/ui/src/a.ts'), appImport('@repo/ui/src/b.ts')],
				exists
			)
		).toEqual([
			'@repo/ui exports ./src/a.ts as ["./src/a.ts"], which this check does not read',
			'@repo/ui exports ./src/b.ts as {"import":{"default":"./src/b.ts"}}, which this check does not read',
			'@repo/ui exports ./src/button.ts as null, which this check does not read'
		]);
	});

	it('fails a specifier that resolves to no entry', () => {
		expect(
			exportProblems([ui()], [...imported, appImport('@repo/ui/src/button.js')], exists)
		).toEqual([
			'apps/web/src/page.ts imports @repo/ui/src/button.js, which no exports entry of @repo/ui names'
		]);
	});

	it('fails an entry whose value names no file', () => {
		expect(
			exportProblems([ui()], imported, (path) => path !== 'packages/ui/src/button.ts')
		).toEqual(['@repo/ui exports ./src/button.ts as ./src/button.ts, which names no file']);
	});

	it('fails an entry whose key names another file than its value', () => {
		expect(
			exportProblems([ui({ ...exports, './src/button.ts': './src/catalog.ts' })], imported, exists)
		).toContain('@repo/ui exports ./src/button.ts as ./src/catalog.ts, which is another file');
	});

	it('fails a key that drops a prefix of its value, outside the published plugin names', () => {
		const plugin: WorkspacePackage = {
			root: 'packages/eslint-plugin/',
			name: 'eslint-plugin-saas-starter',
			exports: { '.': './src/index.js', './rules.js': './src/rules.js' }
		};
		const pluginFiles = new Set([
			'packages/eslint-plugin/src/index.js',
			'packages/eslint-plugin/src/rules.js'
		]);
		expect(
			exportProblems(
				[ui({ './button.ts': './src/button.ts' }), plugin],
				[
					appImport('@repo/ui/button.ts'),
					appImport('eslint-plugin-saas-starter'),
					appImport('eslint-plugin-saas-starter/rules.js')
				],
				(path) => files.has(path) || pluginFiles.has(path)
			)
		).toEqual([
			'@repo/ui exports ./button.ts as ./src/button.ts, which is another file',
			'eslint-plugin-saas-starter exports ./rules.js as ./src/rules.js, which is another file'
		]);
	});

	it('fails a second entry without an extension for one file', () => {
		expect(
			exportProblems(
				[ui({ ...exports, './src/button': './src/button.ts' })],
				[...imported, appImport('@repo/ui/src/button')],
				exists
			)
		).toEqual([
			'@repo/ui exports ./src/button as ./src/button.ts, which is another file',
			'@repo/ui exports packages/ui/src/button.ts as ./src/button and ./src/button.ts'
		]);
	});

	it('fails two entries of one kind for one file', () => {
		expect(
			exportProblems(
				[ui({ ...exports, './button.ts': './src/button.ts' })],
				[...imported, appImport('@repo/ui/button.ts')],
				exists
			)
		).toContain('@repo/ui exports packages/ui/src/button.ts as ./button.ts and ./src/button.ts');
	});

	it('fails an API entry and a testing entry for one file', () => {
		expect(
			exportProblems(
				[ui({ ...exports, './src/catalog.ts': './src/catalog.ts' })],
				[...imported, appImport('@repo/ui/src/catalog.ts')],
				exists
			)
		).toEqual([
			'@repo/ui exports packages/ui/src/catalog.ts as ./src/catalog.ts and ./testing/src/catalog.ts'
		]);
	});
});

describe('the written forms of a stylesheet', () => {
	const sheet = 'apps/web/src/routes/forms.css';
	const read = (text: string) =>
		packageSpecifiers(sheet, text).map((specifier) => ({ file: sheet, specifier, suite: false }));
	const marker = { './src/marker.css': './src/marker.css' };
	const markerFiles = (path: string) => path === 'packages/ui/src/marker.css';

	it('counts a quoted directive that names the matching export', () => {
		expect(
			exportProblems([ui(marker)], read("@import '@repo/ui/src/marker.css';\n"), markerFiles)
		).toEqual([]);
		expect(
			exportProblems([ui(marker)], read("@config '@repo/ui/src/marker.css';\n"), markerFiles)
		).toEqual([]);
	});

	it('names a quoted directive whose subpath no export holds', () => {
		expect(
			exportProblems([ui({})], read("@import '@repo/ui/src/marker.css';\n"), markerFiles)
		).toEqual([
			'apps/web/src/routes/forms.css imports @repo/ui/src/marker.css, which no exports entry of @repo/ui names'
		]);
	});

	it.each([
		['a bare url()', ".a { background: url('@repo/ui/src/marker.css'); }\n"],
		['a directive with a suffix', "@import '@repo/ui/src/marker.css?inline';\n"],
		['an escaped package name', "@import '@repo\\/ui/src/marker.css';\n"]
	])('counts no importer for %s', (_, text) => {
		expect(read(text)).toEqual([]);
		expect(exportProblems([ui(marker)], read(text), markerFiles)).toEqual([
			'@repo/ui exports ./src/marker.css, which no file of another workspace imports'
		]);
	});
});

describe('readPackageImports', () => {
	it('reads an import through an imports entry whose target is a package as that package import', () => {
		const checkout = mkdtempSync(join(tmpdir(), 'workspace-exports-'));
		const files = {
			'apps/web/vite.config.ts':
				"import { button } from '#repo/ui/src/button.ts';\nimport { local } from '#lib/local.ts';\n"
		};
		try {
			for (const [path, text] of Object.entries(files)) {
				mkdirSync(dirname(join(checkout, path)), { recursive: true });
				writeFileSync(join(checkout, path), text);
			}
			const web: WorkspacePackage = {
				root: 'apps/web/',
				name: '@repo/web',
				exports: {},
				imports: { '#repo/*': '@repo/*', '#lib/*': './src/lib/*' }
			};
			expect(readPackageImports(checkout, Object.keys(files), [web, ui()], () => false)).toEqual([
				{ file: 'apps/web/vite.config.ts', specifier: '@repo/ui/src/button.ts', suite: false }
			]);
		} finally {
			rmSync(checkout, { recursive: true, force: true });
		}
	});
});
