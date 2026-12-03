import type { Replacement } from './replacements.ts';

const LOADER_DIRECTORIES = `const manifest: { workspaces?: string[] } = JSON.parse(
	readFileSync(path.join(ROOT, 'package.json'), 'utf8')
);
const members = (manifest.workspaces ?? []).flatMap((pattern) =>
	pattern.endsWith('/*')
		? readdirSync(path.join(ROOT, pattern.slice(0, -2)), { withFileTypes: true })
				.filter((entry) => entry.isDirectory())
				.map((entry) => \`\${pattern.slice(0, -1)}\${entry.name}\`)
		: [pattern]
);
const directories = [
	'.',
	...members.filter((member) => existsSync(path.join(ROOT, member, 'package.json')))
];

`;

const LOADER_CASES = `describe("Bun's default dotenv loader", () => {
	it.each(directories)('has a bunfig.toml in %s', (directory) => {
		expect(existsSync(path.join(ROOT, directory, 'bunfig.toml')), directory).toBe(true);
	});

	it.each(directories.slice(0, 2))('stays off under the bunfig.toml of %s', (directory) => {
		const config = path.join(ROOT, directory, 'bunfig.toml');
`;

const REDUCE_MANIFEST_CASES = `const manifestText = (root: WorkspaceRoot) =>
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

describe('reduceManifest', () => {
	it('returns the text unchanged when no set is removed, whatever its formatting', () => {
		const compact = '{"scripts":{"test":"vitest"},"devDependencies":{}}';
		expect(reduceManifest(compact, [])).toBe(compact);
	});

	it.each<Row>([
		[
			'',
			"bun run --filter './apps/*' --filter './packages/*' test",
			['check:reduced-export', 'check:created-project', 'test:upstream-report'],
			[
				'@confect/core',
				'@tailwindcss/oxide',
				'strip-ansi',
				'svelte-streamdown',
				'tinyglobby',
				'yaml'
			]
		],
		[
			'apps/web/',
			'bun run test:unit && bun run check:table-scroll && bun run check:streamdown-overlay',
			['check:docs-fixture', 'test:e2e', 'test:e2e:headed'],
			[
				'@axe-core/playwright',
				'@confect/core',
				'@confect/server',
				'@repo/emails',
				'@sentry/core',
				'convex-test',
				'dom-accessibility-api',
				'miniflare'
			]
		],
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

	it.each<WorkspaceRoot>(['packages/backend/', 'packages/ui/', 'packages/emails/', 'packages/tooling/'])(
		'drops the testing entries of %spackage.json and keeps its other entries',
		(root) => {
			const full: Manifest = JSON.parse(manifestText(root));
			const reduced: Manifest = JSON.parse(reduceManifest(manifestText(root), ['tests'], root));
			const keys = Object.keys(full.exports ?? {});
			const testing = keys.filter((key) => key.startsWith('./testing/'));

			expect(testing).not.toEqual([]);
			expect(removed(full.exports, reduced.exports)).toEqual(testing);
			expect(Object.keys(reduced.exports ?? {})).toEqual(
				keys.filter((key) => !key.startsWith('./testing/'))
			);
		}
	);

	it.each<[string, (full: Manifest) => Manifest, string]>([
		[
			'whose suite scripts were renamed',
			(full) => {
				const { 'test:e2e': e2e = '', ...scripts } = full.scripts;
				return { ...full, scripts: { ...scripts, 'ci:e2e': e2e } };
			},
			'it names the scripts ["check:docs-fixture","test:e2e:headed"] and the devDependencies ["@axe-core/playwright","@confect/core","@confect/server","@repo/emails","@sentry/core","convex-test","dom-accessibility-api","miniflare"]'
		],
		[
			'that is reduced but has miniflare back',
			(full) => {
				const reduced: Manifest = JSON.parse(
					reduceManifest(JSON.stringify(full), ['tests'], 'apps/web/')
				);
				return {
					...reduced,
					devDependencies: { ...reduced.devDependencies, miniflare: '^4.0.0' }
				};
			},
			'it names the scripts [] and the devDependencies ["miniflare"]'
		]
	])('throws for an app manifest %s', (_, shape, names) => {
		const text = JSON.stringify(shape(JSON.parse(manifestText('apps/web/'))));

		expect(() => reduceManifest(text, ['tests'], 'apps/web/')).toThrow(
			\`apps/web/package.json is neither full nor reduced for the tests set: \${names}\`
		);
	});

	it.each<WorkspaceRoot>(['', 'apps/web/', 'packages/backend/', 'packages/ui/'])(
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

const PATH_SET_ROOT_CASE = `\tit('removes only scripts that package.json has', () => {
		const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

		expect(
			Object.values(pathSets).flatMap(({ removedScripts }) =>
				removedScripts.filter((script) => !Object.hasOwn(scripts, script))
			)
		).toEqual([]);
	});
});
`;

const PATH_SET_MANIFEST_CASE = `	it('removes only scripts that the manifest of each workspace has', () => {
		expect(
			Object.values(pathSets).flatMap(({ workspaceManifests }) =>
				Object.entries(workspaceManifests).flatMap(([workspace, { removedScripts }]) => {
					if (removedScripts.length === 0) return [];
					const { scripts } = JSON.parse(
						readFileSync(join(root, workspace, 'package.json'), 'utf8')
					);
					return removedScripts
						.filter((script) => !Object.hasOwn(scripts, script))
						.map((script) => \`\${workspace}package.json lacks \${script}\`);
				})
			)
		).toEqual([]);
	});
});
`;

export const SETUP_REPLACEMENTS: readonly Replacement[] = [
	{
		from: 'scripts/export-profile.test.ts',
		sha256: '885d570f4e1f50a407b4ea979161d9c3d4cb44678bea845620de3eb1b146d827',
		content: [
			[
				"import { FLAT_TREE } from '../packages/tooling/src/path-sets';",
				"import { FLAT_TREE, type WorkspaceRoot } from '../packages/tooling/src/path-sets';"
			],
			{
				from: 'const manifestText = readFileSync(',
				until: "describe('deletePathSets', () => {",
				to: REDUCE_MANIFEST_CASES
			}
		]
	},
	{
		from: 'scripts/path-sets.contract.test.ts',
		sha256: 'da9e6c1fbba4e9dbd2a88e9ab54b834a1e58f16d51f666004dc7fd7f256abd78',
		content: [
			[
				"import { FLAT_TREE, inPathSets, isPathSetNameList, pathSets } from '../packages/tooling/src/path-sets';",
				"import { inPathSets, isPathSetNameList, pathSets } from '../packages/tooling/src/path-sets';\nimport { SETUP_LAYOUTS } from './template-setup';"
			],
			[
				"const confectModules = tracked('src/lib/confect/*.ts');",
				"const confectModules = tracked('packages/backend/confect/*.ts');"
			],
			[
				"inPathSets(FLAT_TREE, path, ['tests'])",
				"inPathSets(SETUP_LAYOUTS[3].tree, path, ['tests'])"
			],
			[PATH_SET_ROOT_CASE, PATH_SET_MANIFEST_CASE]
		]
	},
	{
		from: 'scripts/bun-dotenv-loader.test.ts',
		sha256: '6dd04d79079f1b714e056c72701ba2c5970f6b9adc7cfba92f151903bdc4788a',
		content: [
			['\tmkdtempSync,\n\treadFileSync,\n', '\tmkdtempSync,\n\treaddirSync,\n\treadFileSync,\n'],
			["const CREATOR = 'packages/create-saas-starter';\n", ''],
			{
				from: 'const manifest: { workspaces?: string[] } = JSON.parse(',
				until: 'const scratches: string[] = [];',
				to: LOADER_DIRECTORIES
			},
			{
				from: `describe("Bun's default dotenv loader", () => {`,
				until: '\t\texpect(existsSync(config), `${directory} has no bunfig.toml`).toBe(true);\n',
				to: LOADER_CASES
			}
		]
	}
];

const REDUCED_EXPORT_USAGE = ` * Usage: bun scripts/check-reduced-export.ts [--created-project]
 *
 * Without a flag, the copy gets the exporter, a non-frozen install that reconciles bun.lock, a frozen install,
 * Confect codegen, the backend inventory, the clean-output check of the codegen, the lint scope
 * (both Knip runs included), the types scope and the build. The check fails when a step fails,
 * when the backend inventory of the copy differs from the full tree's minus the entries the sets
 * remove, or when the copy differs from the full tree outside the export contract: every tracked
 * path of the removed sets is gone, and of the other tracked files only \`contractFiles\` may
 * change their content, none its mode.
 *
 * With \`--created-project\`, the copy gets \`bun run setup\` with the three core options, as the
 * creator passes them for a project with tests, the creator's install steps for the tree's setup
 * version, and every tooling test under \`vitest.tooling.config.ts\`.
 */`;

const REDUCED_EXPORT_SETTINGS = `const sets: readonly PathSetName[] = ['tests'];
const { tree } = SETUP_LAYOUTS[3];
const workspaces: readonly WorkspaceRoot[] = ['', ...tree.workspaces];
const contractFiles = new Set([...workspaces.map((root) => \`\${root}package.json\`), 'bun.lock']);
const BACKEND = 'packages/backend';
const codegenRoots = [\`\${BACKEND}/convex\`, \`\${BACKEND}/confect/_generated\`];
const INVENTORY_READER = \`\${BACKEND}/scripts/backend-inventory.ts\`;
`;

const REDUCED_EXPORT_INVENTORY = `type Inventory = Readonly<Record<string, readonly string[]>>;

function backendInventory(reader: string, checkout: string): Inventory {
	const result = spawnSync('bun', [reader, join(checkout, BACKEND)], {
		cwd: join(checkout, BACKEND),
		encoding: 'utf8',
		env,
		maxBuffer: 64 * 1024 * 1024
	});
	if (result.status !== 0)
		fail(\`The backend inventory of \${checkout} exited with \${result.status}:\\n\${result.stderr}\`);
	return JSON.parse(result.stdout);
}

function inventoryViolations(expected: Inventory, actual: Inventory): string[] {
	return [...new Set([...Object.keys(expected), ...Object.keys(actual)])].flatMap((kind) => {
		const present = new Set(actual[kind]);
		const wanted = new Set(expected[kind]);
		return [
			...[...wanted].filter((entry) => !present.has(entry)).map((entry) => \`missing \${kind}\\t\${entry}\`),
			...[...present].filter((entry) => !wanted.has(entry)).map((entry) => \`extra \${kind}\\t\${entry}\`)
		];
	});
}

`;

const REDUCED_EXPORT_START = `	const omitted = tracked.filter((path) => inPathSets(tree, path, sets));
	const reader = join(root, INVENTORY_READER);
	const expected = backendInventory(reader, root);
	const full = copyTree(root, copy, tracked);
	const deleted = deletePathSets(copy, tracked, sets, tree);
	for (const workspace of workspaces) {
		const manifest = join(copy, \`\${workspace}package.json\`);
		writeFileSync(manifest, reduceManifest(readFileSync(manifest, 'utf8'), sets, workspace));
	}
`;

const REDUCED_EXPORT_CODEGEN = `	step(copy, 'Confect codegen', 'bun', 'run', '--filter', '@repo/backend', 'confect:codegen');
	const inventory = inventoryViolations(expected, backendInventory(reader, copy));
	if (inventory.length > 0) {
		fail(
			\`The backend inventory of the export differs from the full inventory minus \${sets.join(', ')}:\\n\${inventory.join('\\n')}\`
		);
	}
	console.log('== Backend inventory matches the full inventory minus the removed sets');
`;

export const REDUCED_EXPORT_REPLACEMENTS: readonly Replacement[] = [
	{
		from: 'scripts/check-reduced-export.ts',
		sha256: '117c25b8e0aa7ddc71add5bb8d693b09e39db65335cc698cad200bc54486b46b',
		content: [
			{
				from: ' * Usage: bun scripts/check-reduced-export.ts',
				until: '\nimport { spawnSync }',
				to: REDUCED_EXPORT_USAGE
			},
			[
				"import { FLAT_TREE, inPathSets, type PathSetName } from '../packages/tooling/src/path-sets';\nimport { setupLayoutOf, type TemplateSetupVersion } from './template-setup';\n",
				"import {\n\tinPathSets,\n\ttype PathSetName,\n\ttype WorkspaceRoot\n} from '../packages/tooling/src/path-sets';\nimport { SETUP_LAYOUTS, setupLayoutOf, type TemplateSetupVersion } from './template-setup';\n"
			],
			{
				from: "const sets: readonly PathSetName[] = ['tests'];",
				until: 'const env = ',
				to: REDUCED_EXPORT_SETTINGS
			},
			['function contractViolations(', `${REDUCED_EXPORT_INVENTORY}function contractViolations(`],
			{
				from: '\tconst omitted = tracked.filter(',
				until: '\tconsole.log(`Exported ',
				to: REDUCED_EXPORT_START
			},
			[
				"\tstep(copy, 'Confect codegen', 'bun', 'run', 'confect:codegen');\n",
				REDUCED_EXPORT_CODEGEN
			],
			[
				"\tstep(copy, 'Build', 'bun', 'run', 'build');",
				"\tstep(copy, 'Build', 'bun', 'run', '--filter', '@repo/web', 'build');"
			]
		]
	}
];
