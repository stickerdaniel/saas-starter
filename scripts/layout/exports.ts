import { posix } from 'node:path';
import {
	isStarterWorkspace,
	PRODUCED_FILES,
	WORKSPACES,
	type StarterWorkspace
} from '../../.agents/skills/upstream-sync/layout/v3.ts';
import { saveManifests } from './manifests.ts';
import {
	compareCodeUnits,
	isSuiteFile,
	StaleInput,
	treeFiles,
	type KeptAlias,
	type LiteralExport,
	type Run
} from './run.ts';
import {
	exportProblems,
	readPackageImports,
	readWorkspacePackages
} from './tree/workspace-exports.ts';

export const LITERAL_EXPORTS: readonly LiteralExport[] = [
	{ owner: 'ui', key: './primitives.css', value: { style: './src/components/ui/primitives.css' } },
	{
		owner: 'ui',
		key: './tokens.css',
		value: { style: './src/components/ui/tokens.css', default: './src/components/ui/tokens.css' }
	},
	{ owner: 'tooling', key: './src/catalog-manifest.ts', value: './src/catalog-manifest.ts' },
	{ owner: 'tooling', key: './tsconfig.base.json', value: './tsconfig.base.json' }
];

const RESOLVED_SUFFIXES = ['', '.ts', '.svelte.ts', '.svelte', '/index.ts', '/index.js'];

export function unservedAliases(
	imports: ReadonlyMap<StarterWorkspace, Readonly<Record<string, string>>>,
	kept: readonly KeptAlias[]
): string[] {
	return kept.flatMap((alias) => {
		const path = alias.specifier.split('?')[0]!;
		const entry = Object.entries(imports.get(alias.owner) ?? {}).find(([key]) =>
			path.startsWith(key.slice(0, -1))
		);
		if (entry) {
			const [key, value] = entry;
			const resolved = posix.join(
				WORKSPACES[alias.owner].root,
				value.slice(0, -1) + path.slice(key.length - 1)
			);
			const base = resolved.replace(/\.js$/, '');
			if (RESOLVED_SUFFIXES.some((suffix) => [resolved, base + suffix].includes(alias.target)))
				return [];
		}
		return [
			`${alias.owner}: ${alias.specifier} resolves to ${alias.target} under no imports entry`
		];
	});
}

/**
 * The `imports` of each manifest from the prefix entries the mapper keeps per workspace and alias,
 * and the prefixes and kept alias imports that no entry serves.
 */
function plannedImports(run: Pick<Run, 'aliasEntries' | 'keptAliases'>): {
	readonly imports: ReadonlyMap<StarterWorkspace, Readonly<Record<string, string>>>;
	readonly problems: readonly string[];
} {
	const imports = new Map<StarterWorkspace, Record<string, string>>();
	const problems: string[] = [];
	for (const { owner, prefix, key, root } of run.aliasEntries) {
		if (!isStarterWorkspace(owner) || owner === 'root') continue;
		if (prefix === '$lib/' && owner === 'web') continue;
		if (!prefix.startsWith('#')) {
			problems.push(`The mapper keeps ${prefix} in ${owner}, which no imports map can serve`);
			continue;
		}
		const directory = posix.relative(WORKSPACES[owner].root, root);
		imports.set(owner, {
			...imports.get(owner),
			[`${key}*`]: `./${directory ? `${directory}/` : ''}*`
		});
	}
	const unserved = unservedAliases(imports, run.keptAliases);
	if (unserved.length) problems.push(`The imports maps miss kept aliases:\n${unserved.join('\n')}`);
	return { imports, problems };
}

export function verifyImports(run: Pick<Run, 'aliasEntries' | 'keptAliases'>): void {
	const { problems } = plannedImports(run);
	if (problems.length) throw new StaleInput(problems.join('\n'));
}

/** Writes each manifest's `imports`, and stops when a prefix or a kept alias import has no entry. */
export function writeImports(run: Run): void {
	verifyImports(run);
	for (const [owner, imports] of plannedImports(run).imports) {
		const manifest = run.manifests.get(owner);
		if (!manifest) throw new Error(`No manifest for ${owner}`);
		manifest.imports = imports;
	}
	saveManifests(run);
}

/** Writes the one `exports` entry of each target that another workspace imports. */
export function writeExports(run: Run): void {
	for (const [owner, exports] of run.exportEntries) {
		const manifest = run.manifests.get(owner);
		if (!manifest) throw new Error(`No manifest for ${owner}`);
		manifest.exports = Object.fromEntries(
			Object.entries({ ...manifest.exports, ...exports }).sort(([a], [b]) => compareCodeUnits(a, b))
		);
	}
	saveManifests(run);
}

/** Stops when an `exports` map of the generated tree does not fit its imports. */
export function checkExports(run: Run): void {
	const files = treeFiles(run);
	const present = new Set([
		...files,
		...PRODUCED_FILES.flatMap(({ outputs }) =>
			outputs.flatMap((output) => run.table.place(output)?.to ?? [])
		)
	]);
	const packages = readWorkspacePackages(run.checkout, files);
	const problems = exportProblems(
		packages,
		readPackageImports(run.checkout, files, packages, isSuiteFile),
		(path) => present.has(path)
	);
	if (problems.length)
		throw new StaleInput(`The exports maps do not fit the tree:\n${problems.join('\n')}`);
}
