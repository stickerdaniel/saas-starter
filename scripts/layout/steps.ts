import { checkCheckoutLayout, verifyCheckoutLayout } from './checkout-layout.ts';
import { writeConfigBundles } from './config-bundles.ts';
import { rewriteDocuments, verifyDocuments } from './documents.ts';
import {
	checkExports,
	LITERAL_EXPORTS,
	verifyImports,
	writeExports,
	writeImports
} from './exports.ts';
import { formatTree } from './format.ts';
import { checkGraph, checkIgnores, checkSparseCheckouts } from './graph.ts';
import { checkSuiteReads, saveManifests, verifyOwners, writeManifests } from './manifests.ts';
import { movePaths, rewriteSpecifiers, verifySpecifiers } from './mapper-steps.ts';
import { removeFlatOutputs, verifyIgnoredOutputs } from './outputs.ts';
import { OWNERS } from './owners.ts';
import { READ_EXPORTS } from './path-literals.ts';
import { PROJECT_FILES, verifyOutputs, writeProjects } from './projects.ts';
import { KEPT_REFERENCES } from './references.ts';
import { REPLACEMENTS, verifyReplacements, writeReplacements } from './replacements.ts';
import { plannedTree } from './plan.ts';
import { writtenTree, type Inputs, type Run, type TreeView } from './run.ts';
import { checkRenovate } from './surroundings.ts';

export type { Run } from './run.ts';

export const INPUTS: Inputs = {
	owners: OWNERS,
	projectFiles: PROJECT_FILES,
	replacements: REPLACEMENTS,
	readExports: READ_EXPORTS,
	literalExports: LITERAL_EXPORTS,
	keptReferences: KEPT_REFERENCES,
	repositoryChecks: true
};

export interface Step {
	readonly name: string;
	/** The file or table the step reads, beyond the flat tree. */
	readonly input: string;
	readonly run: (run: Run) => void | Promise<void>;
	/** Stops on a stale input before any step changes the tree. */
	readonly verify?: (run: Run) => void | Promise<void>;
}

/** A check over the tree: before the move on the planned tree, after it on the written one. */
const treeCheck = (check: (run: Run, tree: TreeView) => void) => ({
	verify: (run: Run) => check(run, plannedTree(run)),
	run: (run: Run) => check(run, writtenTree(run))
});

export const STEPS: readonly Step[] = [
	{
		name: 'move',
		input: '.agents/skills/upstream-sync/layout/v3.ts and the ignored outputs of the flat checkout',
		verify: verifyIgnoredOutputs,
		run: (run) => {
			removeFlatOutputs(run);
			return movePaths(run);
		}
	},
	{
		name: 'specifiers',
		input: '.agents/skills/upstream-sync/scripts/apply-layout.ts --specifiers',
		verify: verifySpecifiers,
		run: rewriteSpecifiers
	},
	{
		name: 'replacements',
		input: 'scripts/layout/replacements.ts and the kept references of scripts/layout/references.ts',
		verify: verifyReplacements,
		run: writeReplacements
	},
	{
		name: 'checkout layout',
		input:
			'scripts/static-checks.test.ts and scripts/__fixtures__/static-checks/workspace-layout.ts',
		verify: verifyCheckoutLayout,
		run: checkCheckoutLayout
	},
	{
		name: 'projects',
		input: 'scripts/layout/projects.ts',
		verify: verifyOutputs,
		run: writeProjects
	},
	{
		name: 'manifests',
		input: 'scripts/layout/owners.ts',
		verify: verifyOwners,
		run: (run) => {
			writeManifests(run);
			saveManifests(run);
		}
	},
	{
		name: 'check renovate',
		input: 'renovate.json and the written manifests',
		...treeCheck(checkRenovate)
	},
	{
		name: 'check sparse checkouts',
		input: 'the sparse-checkout lists of the workflows and the written manifests',
		...treeCheck((_run, tree) => checkSparseCheckouts(tree))
	},
	{
		name: 'check suite reads',
		input: 'the read exports of scripts/layout/path-literals.ts and the tests set of the path sets',
		...treeCheck(checkSuiteReads)
	},
	{
		name: 'documents',
		input:
			'the relative links, the commands and the code-span paths of guides, skills and agent files',
		verify: verifyDocuments,
		run: rewriteDocuments
	},
	{
		name: 'imports',
		input: 'the alias imports that apply-layout.ts keeps',
		verify: verifyImports,
		run: writeImports
	},
	{
		name: 'exports',
		input: 'the package specifiers that apply-layout.ts writes',
		run: writeExports
	},
	{
		name: 'config bundles',
		input: 'the Vite and Vitest configs of each workspace and the files they bundle',
		run: writeConfigBundles
	},
	{ name: 'check exports', input: 'scripts/workspace-exports.ts', run: checkExports },
	{ name: 'check graph', input: 'scripts/check-workspace-graph.ts', run: checkGraph },
	{ name: 'check ignores', input: 'the ignore rules of the tree', run: checkIgnores },
	{
		name: 'format',
		input: 'the root Prettier config, over every file the steps wrote or rewrote',
		run: formatTree
	}
];
