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
	paths.map((entry) => `${indent}'${entry}',\n`).join('');

const TEST_FORMS = String.raw`/**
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
`;

const PER_COMMAND = String.raw`				.filter((command) => startsTests(command) && !SELECTOR_ASSIGNMENT.test(command))
				.flatMap((command) => {
					const run = testRun(command);
					expect(run, command).toBeDefined();
					const { workspace = '', script = '', files = [] } = run ?? {};
					const form = TEST_FORMS[workspace];
					expect(form?.script, command).toBe(script);
					const manifest = JSON.parse(read(path.posix.join(workspace, 'package.json'))) as {
						scripts?: Record<string, string>;
					};
					expect(manifest.scripts?.[script] ?? '', command).toMatch(form?.body ?? /^$/);
`;

const PER_FILE = `					for (const file of files) {
						expect(file, command).toMatch(ROOT_TEST_FILE);
						expect(path.posix.normalize(file), command).toBe(file);
						expect(isFile(path.posix.join(workspace, file)), \`a file: \${command}\`).toBe(true);
						expect(
							workspace === ''
								? rootCollects(toolingConfig.test, file)
								: memberDiscovery(REPOSITORY_ROOT, workspace).has(file),
							\`discovered: \${command}\`
						).toBe(true);
					}
					return run === undefined ? [] : wholeFiles(run);
`;

const WINDOWS_CHECK_END =
	'\t\t\texpect(new RegExp(runsTests!).test(input), `tests: $' + '{input}`).toBe(true);\n\t\t}\n';

const TEMPLATE_SETUP_CHECK = `
		const templateSetup = parseYaml(
			read('.github/workflows/template-setup-windows.yml')
		) as WorkflowSteps & {
			on: { push: { paths: string[] }; pull_request: { paths: string[] } };
		};
		expect(rootTests(templateSetup, TEMPLATE_SETUP_STEP_CONDITIONS)).toEqual(TEMPLATE_SETUP_TESTS);
		for (const input of inputsOf(TEMPLATE_SETUP_TESTS)) {
			expect(isFile(input), \`a file: \${input}\`).toBe(true);
			expect(selects(templateSetup.on.push.paths, input), \`push: \${input}\`).toBe(true);
			expect(selects(templateSetup.on.pull_request.paths, input), \`pull_request: \${input}\`).toBe(
				true
			);
		}
`;

const CREATOR_ROOT_TESTS =
	'scripts/create-saas-starter.integration.test.ts scripts/create-saas-starter-layout.test.ts scripts/create-saas-starter-marker-format.test.ts scripts/create-saas-starter-release-gate.test.ts scripts/create-saas-starter-workflows.test.ts';

/** The workflow guard of the tree: command forms per workspace, tree paths and the template setup guard. */
export const WORKFLOW_GUARD: Readonly<Record<string, PathLiteralEdits>> = {
	'scripts/create-saas-starter-workflows.test.ts': {
		sha256: 'a23d23cba3630ea1fb0b42708b6db091fbf64c4d517240bde65437e2288f3071',
		edits: [
			[
				"} from './check-reduced-export.ts';\n",
				"} from './check-reduced-export.ts';\nimport { rootCollects, startsTests, testRun, wholeFiles, workspaceOf } from './workflow-commands.ts';\nimport { memberDiscovery } from './workflow-discovery.ts';\n"
			],
			{
				from: "const ROOT_TESTS_RUN = 'bun vitest",
				until: 'const SELECTOR_ASSIGNMENT',
				to: TEST_FORMS
			},
			["const TEST_NAME_OPTION = / -t '[^']*'$/;\n", ''],
			['const ROOT_TEST_FILE = /^scripts\\/', 'const ROOT_TEST_FILE = /^(?:scripts|src|test)\\/'],
			[
				'const COMPUTED_IMPORTS: Readonly<Record<string, readonly string[]>> = {\n',
				"const COMPUTED_IMPORTS: Readonly<Record<string, readonly string[]>> = {\n\t'.agents/skills/upstream-sync/scripts/load-boundary.ts': ['url'],\n"
			],
			[
				'const READ_FROM_THE_CHECKOUT = {\n',
				`const TEMPLATE_FIXTURE_READS = [\n${quoted(TEMPLATE_FIXTURE_READS, '\t')}];\n\nconst READ_FROM_THE_CHECKOUT = {\n`
			],
			[quoted(TEMPLATE_FIXTURE_READS, '\t\t'), '\t\t...TEMPLATE_FIXTURE_READS,\n'],
			["\t\t'scripts/path-sets.ts',\n", "\t\t'packages/tooling/src/path-sets.ts',\n"],
			[
				"\t\t'src/lib/content/legal-metadata.ts',\n\t\t'static/manifest.webmanifest',\n\t\t'src/app.html',\n\t\t'src/lib/docs/catalog.ts'\n",
				"\t\t'apps/web/src/lib/content/legal-metadata.ts',\n\t\t'apps/web/static/manifest.webmanifest',\n\t\t'apps/web/src/app.html',\n\t\t'apps/web/src/lib/docs/catalog.ts'\n"
			],
			[
				"\t\t'.github/workflows/windows-process-lifecycle.yml'\n\t],\n",
				"\t\t'.github/workflows/windows-process-lifecycle.yml',\n\t\t'.github/workflows/template-setup-windows.yml',\n\t\t'package.json',\n\t\t'apps/web/package.json',\n\t\t'packages/backend/package.json',\n\t\t'packages/tooling/package.json',\n\t\t'packages/create-saas-starter/package.json'\n\t],\n\t'scripts/template-setup.test.ts': [...TEMPLATE_FIXTURE_READS],\n\t'scripts/template-setup.integration.test.ts': [\n\t\t...TEMPLATE_FIXTURE_READS,\n\t\t'package.json',\n\t\t'README.md',\n\t\t'bun.lock',\n\t\t'apps/web/wrangler.toml',\n\t\t'packages/product-config/src/config/legal.ts',\n\t\t'packages/product-config/src/config/site.ts',\n\t\t'apps/web/src/lib/content/legal-content-dates.ts',\n\t\t'apps/web/src/lib/content/legal-metadata.ts'\n\t],\n"
			],
			{ all: "'scripts/third-party-licenses/", to: "'apps/web/scripts/third-party-licenses/" },
			[
				"\t'scripts/create-saas-starter.integration.test.ts'\n];\n",
				"\t'scripts/create-saas-starter.integration.test.ts'\n];\nconst TEMPLATE_SETUP_TESTS: GuardedRootTest[] = [\n\t'scripts/template-setup.test.ts',\n\t'scripts/template-setup.integration.test.ts'\n];\n"
			],
			[
				'const CREATOR_STEP_CONDITIONS = [undefined];\n',
				'const CREATOR_STEP_CONDITIONS = [undefined];\nconst TEMPLATE_SETUP_STEP_CONDITIONS = [undefined];\n'
			],
			{
				from: '\t\t\t\t.filter(\n\t\t\t\t\t(command) =>\n\t\t\t\t\t\tcommand.includes',
				until: '\t\t\t\t\texpect(step.run?.trim(), command).toBe(command);',
				to: PER_COMMAND
			},
			{
				from: '\t\t\t\t\tconst files = command\n',
				until: '\t\t\t\t})\n\t\t)\n\t);\n}',
				to: PER_FILE
			},
			[
				"\tif (tsconfig === undefined) throw new Error('vitest.tooling.config.ts names no tsconfig');\n",
				"\tif (tsconfig === undefined) throw new Error('vitest.tooling.config.ts names no tsconfig');\n\tconst configs = [\n\t\t...new Set(tests.map((test) => TEST_FORMS[workspaceOf(Object.keys(TEST_FORMS), test)]!.config))\n\t];\n"
			],
			[
				"\t\t\t'vitest.tooling.config.ts',\n\t\t\t...toolingTestSettings",
				'\t\t\t...configs,\n\t\t\t...toolingTestSettings'
			],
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
