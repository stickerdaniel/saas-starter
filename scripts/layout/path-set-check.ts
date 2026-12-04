import { WORKSPACES, type StarterWorkspace } from '../../.agents/skills/upstream-sync/layout/v3.ts';
import { compareCodeUnits } from '../../.agents/skills/upstream-sync/scripts/layout-mapper.ts';
import { pathSets, type ManifestReduction, type WorkspaceRoot } from '../path-sets.ts';
import type { OwnerTables } from './owners.ts';

const rootOf = (workspace: StarterWorkspace): WorkspaceRoot => WORKSPACES[workspace].root;

/** The reductions of the tests set for the members that only the tree has. */
export const MEMBER_REDUCTIONS = {
	'packages/backend/': {
		removedScripts: ['test:bun'],
		replacedScripts: { test: 'vitest --run --passWithNoTests' },
		devDependencies: ['parse5']
	},
	'packages/eslint-plugin/': {
		removedScripts: [],
		replacedScripts: {},
		devDependencies: ['svelte-eslint-parser', 'typescript-eslint']
	},
	'packages/ui/': {
		removedScripts: [],
		replacedScripts: {},
		devDependencies: ['@tailwindcss/node', '@tailwindcss/oxide', '@tolgee/format-icu']
	}
} as const satisfies Partial<Record<WorkspaceRoot, ManifestReduction>>;

/** What the tests set removes from the web manifest on the tree beyond its flat entry. */
const WEB_TEST_ADDITIONS = {
	removedScripts: ['test:properties'],
	devDependencies: ['@antithesishq/bombadil']
} as const;

const FLAT_WEB_TESTS = pathSets.tests.workspaceManifests['apps/web/'];
if (FLAT_WEB_TESTS === undefined)
	throw new Error('the tests set of scripts/path-sets.ts has no web entry');

/** The flat and the tree entry of the web manifest in the tests set. */
export const WEB_TESTS = {
	flat: FLAT_WEB_TESTS,
	tree: {
		...FLAT_WEB_TESTS,
		removedScripts: [...FLAT_WEB_TESTS.removedScripts, ...WEB_TEST_ADDITIONS.removedScripts].sort(
			compareCodeUnits
		),
		devDependencies: [
			...FLAT_WEB_TESTS.devDependencies,
			...WEB_TEST_ADDITIONS.devDependencies
		].sort(compareCodeUnits)
	}
} satisfies Record<'flat' | 'tree', ManifestReduction>;

function grouped(entries: Iterable<[WorkspaceRoot, string]>): Map<WorkspaceRoot, string[]> {
	const groups = new Map<WorkspaceRoot, string[]>();
	for (const [root, value] of entries) groups.set(root, [...(groups.get(root) ?? []), value]);
	return groups;
}

const listed = (values: readonly string[]) => [...values].sort(compareCodeUnits).join(', ');

export function pathSetProblems(owners: OwnerTables): string[] {
	return Object.entries(pathSets).flatMap(([name, set]) => {
		const manifests: Readonly<Partial<Record<WorkspaceRoot, ManifestReduction>>> = {
			...set.workspaceManifests,
			...(name === 'tests' && { ...MEMBER_REDUCTIONS, 'apps/web/': WEB_TESTS.tree })
		};
		const scripts = grouped(
			set.removedScripts.flatMap((script): Array<[WorkspaceRoot, string]> => {
				const owner = owners.scripts[script];
				return owner ? [[rootOf(owner), script]] : [];
			})
		);
		const dependencies = grouped(
			set.devDependencies.flatMap((dependency) =>
				(owners.dependencies[dependency] ?? []).map((holder): [WorkspaceRoot, string] => [
					rootOf(holder),
					dependency
				])
			)
		);
		const roots = new Set<WorkspaceRoot>([
			...scripts.keys(),
			...dependencies.keys(),
			...(Object.keys(manifests) as WorkspaceRoot[])
		]);
		return [...roots].sort(compareCodeUnits).flatMap((root) => {
			const declared = manifests[root];
			const label = `the ${name} set of scripts/path-sets.ts for ${root || 'the root '}package.json`;
			const problems: string[] = [];
			const expectedScripts = listed(scripts.get(root) ?? []);
			const expectedDependencies = listed(dependencies.get(root) ?? []);
			if (listed(declared?.removedScripts ?? []) !== expectedScripts) {
				problems.push(
					`${label} removes the scripts [${listed(declared?.removedScripts ?? [])}], and owners.ts places [${expectedScripts}] there`
				);
			}
			const removed = declared?.devDependencies ?? [];
			const derived = dependencies.get(root) ?? [];
			const kept = derived.filter((dependency) => !removed.includes(dependency));
			const foreign = removed.filter(
				(dependency) =>
					!derived.includes(dependency) &&
					!(owners.dependencies[dependency] ?? []).some((holder) => rootOf(holder) === root)
			);
			if (kept.length > 0 || foreign.length > 0) {
				problems.push(
					`${label} removes the devDependencies [${listed(removed)}], and owners.ts places [${expectedDependencies}] there`
				);
			}
			return problems;
		});
	});
}
