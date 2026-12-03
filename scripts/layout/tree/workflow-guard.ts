import type { PathLiteralEdits } from '../path-literals.ts';

const TEMPLATE_FIXTURE_READS = [
	'scripts/__fixtures__/template-setup/package.json',
	'scripts/__fixtures__/template-setup/bun.lock',
	'scripts/__fixtures__/template-setup/README.md',
	'scripts/__fixtures__/template-setup/wrangler.toml',
	'scripts/__fixtures__/template-setup/src/lib/config/legal.ts',
	'scripts/__fixtures__/template-setup/src/lib/config/site.ts',
	'scripts/__fixtures__/template-setup/src/lib/content/legal-content-dates.ts'
];

const quoted = (paths: readonly string[], indent: string) =>
	paths.map((entry) => `${indent}'${entry}'`).join(',\n');

const FORMS_AND_WALK = String.raw`const ROOT = '';

/**
 * The one script a workflow step starts with chosen test files in each workspace, and the body
 * that script must have: one Vitest start with the workspace's config and --run, so the files Bun
 * appends reach Vitest.
 */
const TEST_FORMS: Readonly<Record<string, { script: string; body: RegExp; config: string }>> = {
	'': {
		script: 'test:root',
		body: /^vitest --config vitest\.tooling\.config\.ts --run(?: --passWithNoTests)?$/,
		config: 'vitest.tooling.config.ts'
	},
	'apps/web': { script: 'test:files', body: /^vitest --run$/, config: 'apps/web/vite.config.ts' },
	'packages/backend': {
		script: 'test:files',
		body: /^vitest --run$/,
		config: 'packages/backend/vitest.config.ts'
	},
	'packages/tooling': {
		script: 'test:files',
		body: /^vitest --run$/,
		config: 'packages/tooling/vitest.config.ts'
	},
	'packages/create-saas-starter': {
		script: 'test:files',
		body: /^vitest --run$/,
		config: 'packages/create-saas-starter/vitest.config.ts'
	}
};
const TEST_RUN = /^bun run (?:--cwd ([\w./-]+) )?(test:[\w-]+) (.+)$/;
const SELECTOR_ASSIGNMENT = /^(?:runner|test)_pattern='/;
const TEST_NAME_OPTION = / -t '[^']*'$/;
const TEST_FILE = /^(?:scripts|src|test)\/[\w./-]+\.test\.ts$/;
const DEFAULT_INCLUDE = ['**/*.test.ts'];

const GENERATED_PROJECT_FIXTURES = 'scripts/__fixtures__/template-setup/';

/** The dynamic imports with a computed specifier that the walk accepts, by file. */
const COMPUTED_IMPORTS: Readonly<Record<string, readonly string[]>> = {
	'.agents/skills/upstream-sync/scripts/load-boundary.ts': ['url'],
	'scripts/template-setup.ts': ['pathToFileURL(file.path).href']
};

const TEMPLATE_FIXTURE_READS = [
${quoted(TEMPLATE_FIXTURE_READS, '\t')}
];

const READ_FROM_THE_CHECKOUT = {
	'scripts/create-saas-starter.integration.test.ts': [
		...TEMPLATE_FIXTURE_READS,
		'scripts/template-setup.ts',
		'scripts/export-profile.ts',
		'packages/tooling/src/path-sets.ts',
		'apps/web/src/lib/content/legal-metadata.ts',
		'apps/web/static/manifest.webmanifest',
		'apps/web/src/app.html',
		'apps/web/src/lib/docs/catalog.ts'
	],
	'scripts/create-saas-starter-layout.test.ts': [],
	'scripts/create-saas-starter-marker-format.test.ts': ['.prettierrc', '.prettierignore'],
	'scripts/create-saas-starter-release-gate.test.ts': [
		'packages/create-saas-starter/package.json',
		'packages/create-saas-starter/src/options.ts',
		'.github/workflows/create-saas-starter.yml'
	],
	'scripts/create-saas-starter-workflows.test.ts': [
		'.github/workflows/create-saas-starter.yml',
		'.github/workflows/static-checks.yml',
		'.github/workflows/windows-process-lifecycle.yml',
		'.github/workflows/template-setup-windows.yml',
		'package.json',
		'apps/web/package.json',
		'packages/backend/package.json',
		'packages/tooling/package.json',
		'packages/create-saas-starter/package.json'
	],
	'scripts/template-setup.test.ts': [...TEMPLATE_FIXTURE_READS],
	'scripts/template-setup.integration.test.ts': [
		...TEMPLATE_FIXTURE_READS,
		'package.json',
		'README.md',
		'bun.lock',
		'apps/web/wrangler.toml',
		'packages/product-config/src/config/legal.ts',
		'packages/product-config/src/config/site.ts',
		'apps/web/src/lib/content/legal-content-dates.ts',
		'apps/web/src/lib/content/legal-metadata.ts'
	],
	'apps/web/scripts/third-party-licenses/kit-build.test.ts': [
		'apps/web/scripts/third-party-licenses/index.ts',
		'apps/web/scripts/third-party-licenses/collect.ts',
		'apps/web/scripts/third-party-licenses/config.ts',
		'apps/web/scripts/third-party-licenses/generated.ts',
		'apps/web/scripts/third-party-licenses/inputs.ts',
		'apps/web/scripts/third-party-licenses/resolve.ts',
		'apps/web/scripts/third-party-licenses/serialize.ts'
	]
} as const satisfies Record<string, readonly string[]>;

type GuardedRootTest = keyof typeof READ_FROM_THE_CHECKOUT;

const CREATOR_WORKFLOW_TESTS: GuardedRootTest[] = [
	'scripts/create-saas-starter.integration.test.ts',
	'scripts/create-saas-starter-layout.test.ts',
	'scripts/create-saas-starter-marker-format.test.ts',
	'scripts/create-saas-starter-release-gate.test.ts',
	'scripts/create-saas-starter-workflows.test.ts'
];
const WINDOWS_JOB_TESTS: GuardedRootTest[] = [
	'apps/web/scripts/third-party-licenses/kit-build.test.ts',
	'scripts/create-saas-starter.integration.test.ts'
];
const TEMPLATE_SETUP_TESTS: GuardedRootTest[] = [
	'scripts/template-setup.test.ts',
	'scripts/template-setup.integration.test.ts'
];

const RUNS_TESTS = "steps.changes.outputs.run_tests == 'true'";
const CREATOR_STEP_CONDITIONS = [undefined];
const TEMPLATE_SETUP_STEP_CONDITIONS = [undefined];
const WINDOWS_STEP_CONDITIONS = [
	RUNS_TESTS,
	RUNS_TESTS + " && hashFiles('packages/create-saas-starter/package.json') != ''"
];

const ROOT_TEST_STEP_KEYS = ['env', 'if', 'name', 'run'];
const ROOT_TEST_STEP_ENV = ['CREATE_SAAS_STARTER_RELEASE_GATE_TEST', 'TEMP', 'TMP'];
const SETTINGS_A_STEP_INHERITS = ['env', 'defaults', 'continue-on-error'] as const;

type InheritedSettings = Partial<Record<(typeof SETTINGS_A_STEP_INHERITS)[number], unknown>>;

interface WorkflowSteps extends InheritedSettings {
	jobs: Record<
		string,
		InheritedSettings & {
			steps?: Array<{ run?: string; if?: string; env?: Record<string, unknown> }>;
		}
	>;
}

const MEMBER_DISCOVERY = new Map<string, ReadonlySet<string>>();

function memberDiscovery(workspace: string): ReadonlySet<string> {
	const known = MEMBER_DISCOVERY.get(workspace);
	if (known !== undefined) return known;
	const directory = path.join(REPOSITORY_ROOT, workspace);
	const listed = spawnSync(
		process.execPath,
		[path.join(directory, 'node_modules/vitest/vitest.mjs'), 'list', '--filesOnly', '--json'],
		{ cwd: directory, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
	);
	if (listed.status !== 0) throw new Error('vitest list failed in ' + workspace + ': ' + listed.stderr);
	const files = new Set(
		(JSON.parse(listed.stdout) as Array<{ file: string }>).map(({ file }) =>
			path.relative(directory, file).split(path.sep).join('/')
		)
	);
	MEMBER_DISCOVERY.set(workspace, files);
	return files;
}

function discovers(workspace: string, file: string): boolean {
	if (workspace !== ROOT) return memberDiscovery(workspace).has(file);
	const { include = DEFAULT_INCLUDE, exclude = [] } = toolingConfig.test ?? {};
	return (
		include.some((glob) => path.posix.matchesGlob(file, glob)) &&
		!exclude.some((glob) => path.posix.matchesGlob(file, glob))
	);
}

function rootTests(
	workflow: WorkflowSteps,
	conditions: ReadonlyArray<string | undefined>
): string[] {
	return Object.values(workflow.jobs).flatMap((job) =>
		(job.steps ?? []).flatMap((step) =>
			(step.run?.split('\n') ?? [])
				.map((command) => command.trim())
				.filter(
					(command) =>
						(TEST_RUN.test(command) || command.includes('vitest')) &&
						!SELECTOR_ASSIGNMENT.test(command)
				)
				.flatMap((command) => {
					const match = TEST_RUN.exec(command);
					expect(match, command).not.toBeNull();
					const [, workspace = ROOT, script, rest = ''] = match ?? [];
					const form = TEST_FORMS[workspace];
					expect(form?.script, command).toBe(script);
					const manifest = JSON.parse(read(path.posix.join(workspace, 'package.json'))) as {
						scripts?: Record<string, string>;
					};
					expect(manifest.scripts?.[script ?? ''] ?? '', command).toMatch(form?.body ?? /^$/);
					expect(step.run?.trim(), command).toBe(command);
					expect(conditions, command).toContain(step.if);
					expect(ROOT_TEST_STEP_KEYS, command).toEqual(expect.arrayContaining(Object.keys(step)));
					expect(ROOT_TEST_STEP_ENV, command).toEqual(
						expect.arrayContaining(Object.keys(step.env ?? {}))
					);
					for (const setting of SETTINGS_A_STEP_INHERITS) {
						expect(workflow[setting], setting + ' of the workflow of ' + command).toBeUndefined();
						expect(job[setting], setting + ' of the job of ' + command).toBeUndefined();
					}
					const files = rest.replace(TEST_NAME_OPTION, '').split(' ');
					for (const file of files) {
						expect(file, command).toMatch(TEST_FILE);
						expect(path.posix.normalize(file), command).toBe(file);
						expect(isFile(path.posix.join(workspace, file)), 'a file: ' + command).toBe(true);
						expect(discovers(workspace, file), 'discovered: ' + command).toBe(true);
					}
					return TEST_NAME_OPTION.test(command)
						? []
						: files.map((file) => path.posix.join(workspace, file));
				})
		)
	);
}

function isFile(relative: string): boolean {
	return (
		statSync(path.join(REPOSITORY_ROOT, relative), { throwIfNoEntry: false })?.isFile() ?? false
	);
}

function computedImports(file: string): string[] {
	const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
	const found: string[] = [];
	const visit = (node: ts.Node) => {
		if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
			const [argument] = node.arguments;
			if (argument && !ts.isStringLiteralLike(argument)) found.push(argument.getText(source));
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return found;
}

function sourcesImportedFrom(seeds: readonly string[]): string[] {
	const sources = new Set<string>();
	const pending = [...seeds];
	for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
		if (sources.has(file)) continue;
		sources.add(file);
		if (!file.endsWith('.ts')) continue;
		for (const expression of computedImports(file)) {
			if (!(COMPUTED_IMPORTS[file] ?? []).includes(expression)) {
				throw new Error(file + ' imports the computed specifier ' + expression);
			}
		}
		const fixture = file.startsWith(GENERATED_PROJECT_FIXTURES);
		for (const { fileName } of ts.preProcessFile(read(file), true, true).importedFiles) {
			if (!fileName.startsWith('.')) continue;
			const target = path.posix.join(path.posix.dirname(file), fileName.replace(/\?.*$/, ''));
			if (fixture && !target.startsWith(GENERATED_PROJECT_FIXTURES)) {
				throw new Error(file + ' imports ' + fileName + ', outside the generated project');
			}
			const source = [target, target.replace(/\.js$/, '.ts'), target + '.ts'].find(isFile);
			if (source === undefined) throw new Error(file + ' imports ' + fileName + ', which is no file');
			pending.push(source);
		}
	}
	return [...sources];
}

function workspaceOf(test: string): string {
	return (
		Object.keys(TEST_FORMS)
			.filter((workspace) => workspace !== ROOT && test.startsWith(workspace + '/'))
			.sort((a, b) => b.length - a.length)[0] ?? ROOT
	);
}

function inputsOf(tests: readonly GuardedRootTest[]): string[] {
	const { tsconfig } = toolingConfig;
	if (tsconfig === undefined) throw new Error('vitest.tooling.config.ts names no tsconfig');
	const configs = [...new Set(tests.map((test) => TEST_FORMS[workspaceOf(test)]!.config))];
	return [
		path.posix.normalize(tsconfig),
		...sourcesImportedFrom([
			...configs,
			...toolingTestSettings.setupFiles.map((file) =>
				path.relative(REPOSITORY_ROOT, file).split(path.sep).join('/')
			),
			...tests,
			...tests.flatMap((test) => READ_FROM_THE_CHECKOUT[test])
		])
	];
}

function selects(paths: readonly string[], input: string): boolean {
	return paths.some((entry) => path.posix.matchesGlob(input, entry));
}

`;

const WINDOWS_CHECK_END =
	'\t\t\texpect(new RegExp(runsTests!).test(input), `tests: $' + '{input}`).toBe(true);\n\t\t}\n';

const TEMPLATE_SETUP_CHECK = String.raw`
		const templateSetup = parseYaml(
			read('.github/workflows/template-setup-windows.yml')
		) as WorkflowSteps & {
			on: { push: { paths: string[] }; pull_request: { paths: string[] } };
		};
		expect(rootTests(templateSetup, TEMPLATE_SETUP_STEP_CONDITIONS)).toEqual(TEMPLATE_SETUP_TESTS);
		for (const input of inputsOf(TEMPLATE_SETUP_TESTS)) {
			expect(isFile(input), 'a file: ' + input).toBe(true);
			expect(selects(templateSetup.on.push.paths, input), 'push: ' + input).toBe(true);
			expect(selects(templateSetup.on.pull_request.paths, input), 'pull_request: ' + input).toBe(
				true
			);
		}
`;

const CREATOR_ROOT_TESTS =
	'scripts/create-saas-starter.integration.test.ts scripts/create-saas-starter-layout.test.ts scripts/create-saas-starter-marker-format.test.ts scripts/create-saas-starter-release-gate.test.ts scripts/create-saas-starter-workflows.test.ts';

/** The workflow guard of the tree: command forms per workspace, tree paths and the rules of W2. */
export const WORKFLOW_GUARD: Readonly<Record<string, PathLiteralEdits>> = {
	'scripts/create-saas-starter-workflows.test.ts': {
		sha256: 'bb7a76af8a5fb706249c4eb7599f4ebac7bed08155b212c705454dd3725a7bda',
		edits: [
			[
				"import { readFileSync, statSync } from 'node:fs';\n",
				"import { spawnSync } from 'node:child_process';\nimport { readFileSync, statSync } from 'node:fs';\n"
			],
			{
				from: "const ROOT_TESTS_RUN = 'bun vitest",
				until: "describe('creator workflows', () => {",
				to: FORMS_AND_WALK
			},
			[
				'expect(new Set([...CREATOR_WORKFLOW_TESTS, ...WINDOWS_JOB_TESTS])).toEqual(',
				'expect(\n\t\t\tnew Set([...CREATOR_WORKFLOW_TESTS, ...WINDOWS_JOB_TESTS, ...TEMPLATE_SETUP_TESTS])\n\t\t).toEqual('
			],
			[WINDOWS_CHECK_END, WINDOWS_CHECK_END + TEMPLATE_SETUP_CHECK],
			[
				`'bun vitest --config vitest.tooling.config.ts --run ${CREATOR_ROOT_TESTS}'`,
				`'bun run test:root ${CREATOR_ROOT_TESTS}'`
			],
			[
				"\t\texpect(windowsLifecycle).toContain(\n\t\t\t'run: bun install --cwd packages/create-saas-starter --frozen-lockfile --ignore-scripts'\n\t\t);",
				"\t\texpect(windowsLifecycle.match(/run: bun install .*/g)).toEqual([\n\t\t\t'run: bun install --frozen-lockfile --ignore-scripts'\n\t\t]);"
			],
			[
				"'run: bun run --cwd packages/create-saas-starter vitest --run test/process.test.ts test/lifecycle.test.ts'",
				"'run: bun run --cwd packages/create-saas-starter test:files test/process.test.ts test/lifecycle.test.ts'"
			]
		]
	}
};
