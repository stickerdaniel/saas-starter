import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { inPathSets, isPathSetNameList, pathSets } from '../packages/tooling/src/path-sets';
import { SETUP_LAYOUTS } from './template-setup';

const root = join(import.meta.dirname, '..');
const tracked = (...pathspecs: string[]) =>
	execFileSync('git', ['ls-files', '-z', '--', ...pathspecs], { cwd: root, encoding: 'utf8' })
		.split('\0')
		.filter(Boolean);
const WORKSPACE_TREE = '';
const lacking = (manifest: string, removedScripts: readonly string[]) => {
	const { scripts } = JSON.parse(readFileSync(join(root, manifest), 'utf8'));
	return removedScripts
		.filter((script) => !Object.hasOwn(scripts, script))
		.map((script) => `${manifest} lacks ${script}`);
};
const confectModules = tracked('packages/backend/confect/*.ts');
const declaration =
	/^export default (?:GroupSpec\.make\(|class \w+ extends MiddlewareSpec\.MiddlewareSpec<)/m;

describe('the tests set', () => {
	it('keeps every Confect declaration, including the ones named *.spec.ts', () => {
		const declarations = confectModules.filter((path) =>
			declaration.test(readFileSync(join(root, path), 'utf8'))
		);

		expect(declarations).toEqual(confectModules.filter((path) => path.endsWith('.spec.ts')));
		expect(
			declarations.filter((path) => inPathSets(SETUP_LAYOUTS[3].tree, path, ['tests']))
		).toEqual([]);
	});
});

describe('templateProfiles', () => {
	it('declares every set this template revision can omit', () => {
		const { templateProfiles } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

		expect(isPathSetNameList(templateProfiles)).toBe(true);
		expect([...templateProfiles].sort()).toEqual(Object.keys(pathSets).sort());
	});

	it('removes only scripts that the manifest of each workspace has', () => {
		expect(
			Object.values(pathSets).flatMap(({ workspaceManifests }) =>
				Object.entries(workspaceManifests).flatMap(([workspace, { removedScripts }]) =>
					removedScripts.length === 0
						? []
						: lacking(`${WORKSPACE_TREE}${workspace}package.json`, removedScripts)
				)
			)
		).toEqual([]);
	});
});
