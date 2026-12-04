/** `scripts/workspace-exports.checkout.test.ts` of the generated tree, which reads the tree it lies in. */
export const WORKSPACE_EXPORTS_TEST = `import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { inPathSets, type WorkspaceRoot } from '../packages/tooling/src/path-sets.ts';
import {
	checkoutFiles,
	exportProblems,
	readPackageImports,
	readWorkspacePackages
} from './workspace-exports.ts';

const checkout = fileURLToPath(new URL('..', import.meta.url));

describe('the exports maps of this checkout', () => {
	it('name every package import of another workspace, and nothing else', () => {
		const present = checkoutFiles(checkout);
		const packages = readWorkspacePackages(checkout, present);
		const tree = {
			layout: 'workspace' as const,
			workspaces: packages.map((workspace) => workspace.root as WorkspaceRoot)
		};
		const isSuite = (path: string) => inPathSets(tree, path, ['tests']);
		expect(
			exportProblems(packages, readPackageImports(checkout, present, packages, isSuite), (path) =>
				existsSync(join(checkout, path))
			)
		).toEqual([]);
	});
});
`;
