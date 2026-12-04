/**
 * The cases that read the manifests of the tree's members from disk: the reductions the
 * generator writes into scripts/path-sets.ts hold for the manifests they name.
 */
export const WORKSPACE_MANIFESTS_TEST = `import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { reduceManifest } from './export-profile';
import type { WorkspaceRoot } from '../packages/tooling/src/path-sets';

const manifestText = (root: WorkspaceRoot) =>
	readFileSync(join(import.meta.dirname, '..', root, 'package.json'), 'utf8');

const CREATOR = 'packages/create-saas-starter/';
const hasCreator = existsSync(join(import.meta.dirname, '..', CREATOR, 'package.json'));

type Row = [WorkspaceRoot, string, string[], string[]];
const creatorRows: Row[] = hasCreator ? [[CREATOR, 'vitest run --passWithNoTests', [], []]] : [];

interface Manifest {
	scripts: Record<string, string>;
	devDependencies?: Record<string, string>;
	exports?: Record<string, string>;
}

const removed = (full: object = {}, reduced: object = {}) =>
	Object.keys(full).filter((name) => !Object.hasOwn(reduced, name));

describe('the reduced manifests of the workspaces', () => {
	it.each<Row>([
		['packages/backend/', 'vitest --run --passWithNoTests', ['test:bun'], ['parse5']],
		...creatorRows,
		[
			'packages/eslint-plugin/',
			'vitest --run --passWithNoTests',
			[],
			['svelte-eslint-parser', 'typescript-eslint']
		],
		[
			'packages/ui/',
			'vitest --run --passWithNoTests',
			[],
			['@tailwindcss/node', '@tailwindcss/oxide', '@tolgee/format-icu']
		]
	])(
		'runs only the remaining suites of %spackage.json and drops what only the tests used',
		(root, test, scripts, dependencies) => {
			const full: Manifest = JSON.parse(manifestText(root));
			const reduced: Manifest = JSON.parse(reduceManifest(manifestText(root), ['tests'], root));

			expect(reduced.scripts.test).toBe(test);
			expect(removed(full.scripts, reduced.scripts)).toEqual(scripts);
			expect(removed(full.devDependencies, reduced.devDependencies)).toEqual(dependencies);
		}
	);

	it.runIf(hasCreator)(
		'keeps the creator test strict in the full tree and its reduced manifest as it is',
		() => {
			const reduced = reduceManifest(manifestText(CREATOR), ['tests'], CREATOR);

			expect(JSON.parse(manifestText(CREATOR)).scripts.test).toBe('vitest run');
			expect(reduceManifest(reduced, ['tests'], CREATOR)).toBe(reduced);
		}
	);

	it.each<WorkspaceRoot>([
		'packages/backend/',
		'packages/ui/',
		'packages/emails/',
		'packages/tooling/'
	])('drops the testing entries of %spackage.json and keeps its other entries', (root) => {
		const full: Manifest = JSON.parse(manifestText(root));
		const reduced: Manifest = JSON.parse(reduceManifest(manifestText(root), ['tests'], root));
		const keys = Object.keys(full.exports ?? {});
		const testing = keys.filter((key) => key.startsWith('./testing/'));

		expect(testing).not.toEqual([]);
		expect(removed(full.exports, reduced.exports)).toEqual(testing);
		expect(Object.keys(reduced.exports ?? {})).toEqual(
			keys.filter((key) => !key.startsWith('./testing/'))
		);
	});

	it.each<WorkspaceRoot>(['packages/backend/', 'packages/ui/'])(
		'returns a reduced %spackage.json as it is',
		(root) => {
			const compact = JSON.stringify(
				JSON.parse(reduceManifest(manifestText(root), ['tests'], root))
			);

			expect(reduceManifest(compact, ['tests'], root)).toBe(compact);
		}
	);
});
`;
