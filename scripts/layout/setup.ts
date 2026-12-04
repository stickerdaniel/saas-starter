import type { Replacement } from './replacements.ts';

export const SETUP_REPLACEMENTS: readonly Replacement[] = [
	{
		from: 'scripts/export-profile.test.ts',
		sha256: '9e589d59dc4d18a89f178019335679cd2870c1362a47889c99443cea84eb4ac4',
		content: [
			[
				"const FLAT_ROOT: Subject = { file: join(import.meta.dirname, '..', 'package.json') };\n",
				''
			],
			{
				from: "\t\t[\n\t\t\t'package.json',\n\t\t\tFLAT_ROOT,",
				until: "\t\t[\n\t\t\t'the workspace root package.json',\n\t\t\tv3(''),",
				to: ''
			},
			{
				from: "\t\t[\n\t\t\t'package.json',\n\t\t\t'whose suite scripts were renamed',",
				until: "\t\t[\n\t\t\t'apps/web/package.json',\n\t\t\t'whose suite scripts were renamed',",
				to: ''
			},
			["\t\t['package.json', FLAT_ROOT],\n", ''],
			[
				"['check:docs-fixture', 'test:e2e', 'test:e2e:headed'],",
				"['check:docs-fixture', 'test:e2e', 'test:e2e:headed', 'test:properties'],"
			],
			[
				"['@axe-core/playwright', '@sentry/core', 'convex-test', 'dom-accessibility-api', 'miniflare']",
				"['@antithesishq/bombadil', '@axe-core/playwright', '@sentry/core', 'convex-test', 'dom-accessibility-api', 'miniflare']"
			],
			[
				'it names the scripts ["check:docs-fixture","test:e2e:headed"] and the devDependencies ["@axe-core/playwright",',
				'it names the scripts ["check:docs-fixture","test:e2e:headed","test:properties"] and the devDependencies ["@antithesishq/bombadil","@axe-core/playwright",'
			]
		]
	},
	{
		from: 'scripts/__fixtures__/template-setup/v3/apps/web/package.json',
		sha256: '497ad27f92835d5045c7b6171d93e30752997f24a700f713231593dc5e9440a2',
		content: [
			[
				'\t\t"test:e2e:headed": "VARLOCK_ENV=test playwright test --headed",\n',
				'\t\t"test:e2e:headed": "VARLOCK_ENV=test playwright test --headed",\n\t\t"test:properties": "bun scripts/ui-properties.ts",\n'
			],
			[
				'\t\t"@axe-core/playwright": "4.14.0",\n',
				'\t\t"@antithesishq/bombadil": "0.8.0",\n\t\t"@axe-core/playwright": "4.14.0",\n'
			]
		]
	},
	{
		from: 'scripts/path-sets.contract.test.ts',
		sha256: 'dc163674634af6ffa59b65a59677f5a40e84ca27b4403c385fdb734514fbc3e6',
		content: [
			[
				"import { FLAT_TREE, inPathSets, isPathSetNameList, pathSets } from '../packages/tooling/src/path-sets';",
				"import { inPathSets, isPathSetNameList, pathSets } from '../packages/tooling/src/path-sets';\nimport { SETUP_LAYOUTS } from './template-setup';"
			],
			[
				"const WORKSPACE_TREE = 'scripts/__fixtures__/template-setup/v3/';",
				"const WORKSPACE_TREE = '';"
			],
			[
				"const confectModules = tracked('src/lib/confect/*.ts');",
				"const confectModules = tracked('packages/backend/confect/*.ts');"
			],
			[
				"inPathSets(FLAT_TREE, path, ['tests'])",
				"inPathSets(SETUP_LAYOUTS[3].tree, path, ['tests'])"
			],
			{
				from: "\tit('removes only scripts that package.json has', () => {",
				until: "\tit('removes only scripts that the manifest of each workspace has', () => {",
				to: ''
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
