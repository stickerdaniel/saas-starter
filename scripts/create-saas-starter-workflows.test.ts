import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { projectMatrix } from '../packages/create-saas-starter/scripts/project-matrix.ts';
import { ARCHIVE_CONTRACTS } from '../packages/create-saas-starter/src/archive.ts';
import {
	assertSupportedBunVersion,
	installSteps,
	setupArguments
} from '../packages/create-saas-starter/src/process.ts';
import type { ResolvedOptions } from '../packages/create-saas-starter/src/prompts.ts';
import toolingConfig from '../vitest.tooling.config.ts';
import {
	CREATED_PROJECT,
	CREATED_PROJECT_INSTALLS,
	CREATED_PROJECT_SETUP
} from './check-reduced-export.ts';
import {
	rootCollects,
	startsTests,
	testRun,
	wholeFiles,
	workspaceOf
} from './workflow-commands.ts';
import { runsWhen } from './github-expression.ts';
import { memberDiscovery } from './workflow-discovery.ts';
import { toolingTestSettings } from '../packages/tooling/src/vitest-settings.ts';

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '..');

const SETUP_NODE = 'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce';
const DOWNLOAD_ARTIFACT = 'actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333';
const MAIN_ONLY =
	"github.repository == 'stickerdaniel/saas-starter' && " +
	"(github.event_name == 'push' || github.event_name == 'workflow_dispatch') && " +
	"github.ref == 'refs/heads/main'";

interface WorkflowJob {
	if?: string;
	needs?: string | string[];
	permissions?: Record<string, string>;
	environment?: string | { name: string };
	concurrency?: unknown;
	uses?: string;
	steps?: Array<{ name?: string; uses?: string; run?: string }>;
}

interface ReleaseWorkflow {
	permissions: unknown;
	jobs: Record<string, WorkflowJob>;
}

function read(relative: string): string {
	return readFileSync(path.join(REPOSITORY_ROOT, relative), 'utf8');
}

function normalizedCondition(job: WorkflowJob): string | undefined {
	return job.if?.replace(/\s+/g, ' ').trim();
}

// Newlines and indentation separate shell commands, so only line endings and
// one final newline are normalized.
function normalizedRun(run: string | undefined): string | undefined {
	return run?.replace(/\r\n/g, '\n').replace(/\n$/, '');
}

const REQUIRE_NPM_RUN = [
	'set -euo pipefail',
	'npm_version="$(npm --version)"',
	`printf '11.5.1\\n%s\\n' "$npm_version" | sort -V -C || {`,
	'  echo "::error::npm $npm_version is older than 11.5.1, which trusted publishing requires."',
	'  exit 1',
	'}'
].join('\n');

const PUBLISH_RUN = [
	'set -euo pipefail',
	'tarball="$RELEASE_DIR/create-saas-starter-$VERSION.tgz"',
	`[ "$(sha256sum "$tarball" | cut -d' ' -f1)" = "$SHA256" ] || {`,
	'  echo "::error::$tarball is not the tarball the release gate checked."',
	'  exit 1',
	'}',
	'packed="sha512-$(openssl dgst -sha512 -binary "$tarball" | openssl base64 -A)"',
	'status=0',
	'view="$(npm view "create-saas-starter@$VERSION" dist.integrity --json --registry https://registry.npmjs.org/ 2>/dev/null)" || status=$?',
	'if [ "$status" -eq 0 ] && [ -n "$view" ]; then',
	'  published="$(jq -r . <<<"$view")"',
	'  [ "$published" = "$packed" ] || {',
	'    echo "::error::npm has create-saas-starter@$VERSION with integrity $published, this run packed $packed. Release the change as a new version."',
	'    exit 1',
	'  }',
	'  published_commit="$(curl -fsSL --retry 3 --max-time 30 "https://registry.npmjs.org/-/npm/v1/attestations/create-saas-starter@$VERSION" |',
	`    jq -er '.attestations[] | select(.predicateType == "https://slsa.dev/provenance/v1") | .bundle.dsseEnvelope.payload | @base64d | fromjson | .predicate.buildDefinition.resolvedDependencies[0].digest.gitCommit')" || {`,
	'    echo "::error::Reading the npm provenance of create-saas-starter@$VERSION failed."',
	'    exit 1',
	'  }',
	'  [ "$published_commit" = "$GITHUB_SHA" ] || {',
	'    echo "::error::create-saas-starter@$VERSION was published from $published_commit, this run is $GITHUB_SHA. Rerun the run of that commit."',
	'    exit 1',
	'  }',
	'  outcome="Already on npm with the same integrity:"',
	`elif [ "$status" -eq 0 ] || [ "$(jq -r '.error.code? // empty' <<<"$view" 2>/dev/null)" = E404 ]; then`,
	'  npm publish "$tarball" --access public --ignore-scripts --registry https://registry.npmjs.org/',
	'  outcome=Published',
	'else',
	'  echo "::error::npm view failed with exit $status: $view"',
	'  exit 1',
	'fi',
	'{',
	'  echo "$outcome create-saas-starter@$VERSION"',
	'  echo',
	'  echo "Tarball sha256: \\`$SHA256\\`"',
	'} >> "$GITHUB_STEP_SUMMARY"'
].join('\n');

function expectCredentialIsolatedRelease({ permissions, jobs }: ReleaseWorkflow): void {
	expect(permissions).toEqual({ contents: 'read' });
	const publishSteps = Object.entries(jobs).flatMap(([id, job]) =>
		(job.steps ?? []).filter((step) => /\bnpm\s+publish\b/.test(step.run ?? '')).map(() => id)
	);
	expect(publishSteps).toEqual(['publish']);

	const publish = jobs.publish!;
	expect(publish.needs).toEqual(['verify', 'release-gate']);
	expect(normalizedCondition(publish)).toBe(
		`${MAIN_ONLY} && needs.release-gate.outputs.publish == 'true'`
	);
	expect(publish.permissions).toEqual({ 'id-token': 'write' });
	expect(
		typeof publish.environment === 'string' ? publish.environment : publish.environment?.name
	).toBe('npm');
	expect(publish.concurrency).toEqual({
		group: 'create-saas-starter-npm-release',
		'cancel-in-progress': false
	});
	// Every step of the credentialed job is pinned or reviewed here, so a new
	// action or command cannot join the job without failing this list, and
	// each run block must match its complete reviewed text.
	const credentialedSteps = publish.steps ?? [];
	expect(
		credentialedSteps.map((step) => (step.uses ? step.uses : `run: ${step.name ?? ''}`))
	).toEqual([
		SETUP_NODE,
		'run: Require npm with trusted publishing support',
		DOWNLOAD_ARTIFACT,
		'run: Publish the tested tarball'
	]);
	expect(normalizedRun(credentialedSteps[1]!.run)).toBe(REQUIRE_NPM_RUN);
	expect(normalizedRun(credentialedSteps[3]!.run)).toBe(PUBLISH_RUN);

	const gate = jobs['release-gate']!;
	expect(gate.needs).toEqual(['verify', 'generated-project']);
	expect(normalizedCondition(gate)).toBe(MAIN_ONLY);
	expect(gate.permissions).toEqual({ contents: 'read' });

	const release = jobs['github-release']!;
	expect(release.steps).toBeUndefined();
	expect(release.uses).toMatch(
		/^stickerdaniel\/release-captain\/\.github\/workflows\/github-release\.yml@[0-9a-f]{40}$/u
	);
	const writers = Object.entries(jobs).filter(([, job]) => job.permissions?.contents === 'write');
	expect(writers.map(([id]) => id)).toEqual(['github-release']);

	for (const [id, job] of Object.entries(jobs)) {
		if (id === 'publish') continue;
		expect(job.permissions ?? {}).not.toHaveProperty('id-token');
		expect(job.concurrency).toBeUndefined();
	}
}

interface InstallStep {
	id?: string;
	if?: string;
	run?: string;
	shell?: string;
	env?: Record<string, string>;
	'working-directory'?: string;
	'timeout-minutes'?: number;
	'continue-on-error'?: boolean;
}

const INSTALL_CONTROLS = [
	'id',
	'if',
	'run',
	'shell',
	'env',
	'working-directory',
	'timeout-minutes',
	'continue-on-error'
] as const;

function installControls(step: InstallStep) {
	return Object.fromEntries(INSTALL_CONTROLS.map((key) => [key, step[key]]));
}

function runsBunInstall(step: InstallStep): boolean {
	return /\bbun (?:install|i|ci)\b/.test(step.run ?? '');
}

function installsDependencies(step: InstallStep): boolean {
	const run = step.run ?? '';
	return (
		runsBunInstall(step) ||
		(/\bcreate-saas-starter app\b/.test(run) && !run.includes('--skip-install'))
	);
}

const VERIFY_INSTALLS = [
	{
		id: 'cli_install',
		modules: 'packages/create-saas-starter/node_modules',
		run: 'exec bun install --cwd packages/create-saas-starter --frozen-lockfile'
	},
	{
		id: 'root_install',
		modules: 'node_modules',
		run: 'exec bun install --frozen-lockfile --ignore-scripts'
	}
] as const;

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
const MEMBER_TESTS = await memberDiscovery(
	REPOSITORY_ROOT,
	Object.keys(TEST_FORMS).filter((workspace) => workspace !== '')
);
const SELECTOR_ASSIGNMENT = /^(?:runner|test)_pattern='/;
const ROOT_TEST_FILE = /^(?:scripts|src|test)\/[\w./-]+\.test\.ts$/;

const GENERATED_PROJECT_FIXTURES = 'scripts/__fixtures__/template-setup/';

const TEMPLATE_FIXTURE_READS = [
	'scripts/__fixtures__/template-setup/package.json',
	'scripts/__fixtures__/template-setup/bun.lock',
	'scripts/__fixtures__/template-setup/README.md',
	'scripts/__fixtures__/template-setup/wrangler.toml',
	'scripts/__fixtures__/template-setup/src/lib/config/legal.ts',
	'scripts/__fixtures__/template-setup/src/lib/config/site.ts',
	'scripts/__fixtures__/template-setup/src/lib/content/legal-content-dates.ts'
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
		'.github/workflows/create-saas-starter.yml',
		'.github/workflows/publish-eslint-plugin.yml'
	],
	'scripts/create-saas-starter-workflows.test.ts': [
		'.github/workflows/create-saas-starter.yml',
		'.github/workflows/static-checks.yml',
		'.github/workflows/unit-tests.yml',
		'.github/workflows/windows-process-lifecycle.yml',
		'.github/workflows/template-setup-windows.yml',
		'package.json',
		'apps/web/package.json',
		'packages/backend/package.json',
		'packages/tooling/package.json',
		'packages/create-saas-starter/package.json'
	],
	'scripts/template-setup.test.ts': [...TEMPLATE_FIXTURE_READS, 'infra/product.ts'],
	'scripts/template-setup.integration.test.ts': [
		...TEMPLATE_FIXTURE_READS,
		'package.json',
		'README.md',
		'bun.lock',
		'infra/product.ts',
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
	`${RUNS_TESTS} && hashFiles('packages/create-saas-starter/package.json') != ''`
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

function rootTests(
	workflow: WorkflowSteps,
	conditions: ReadonlyArray<string | undefined>
): string[] {
	return Object.values(workflow.jobs).flatMap((job) =>
		(job.steps ?? []).flatMap((step) =>
			(step.run?.split('\n') ?? [])
				.map((command) => command.trim())
				.filter((command) => startsTests(command) && !SELECTOR_ASSIGNMENT.test(command))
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
					expect(step.run?.trim(), command).toBe(command);
					expect(conditions, command).toContain(step.if);
					expect(ROOT_TEST_STEP_KEYS, command).toEqual(expect.arrayContaining(Object.keys(step)));
					expect(ROOT_TEST_STEP_ENV, command).toEqual(
						expect.arrayContaining(Object.keys(step.env ?? {}))
					);
					for (const setting of SETTINGS_A_STEP_INHERITS) {
						expect(workflow[setting], `${setting} of the workflow of ${command}`).toBeUndefined();
						expect(job[setting], `${setting} of the job of ${command}`).toBeUndefined();
					}
					for (const file of files) {
						expect(file, command).toMatch(ROOT_TEST_FILE);
						expect(path.posix.normalize(file), command).toBe(file);
						expect(isFile(path.posix.join(workspace, file)), `a file: ${command}`).toBe(true);
						expect(
							workspace === ''
								? rootCollects(toolingConfig.test, file)
								: MEMBER_TESTS.get(workspace)?.has(file),
							`discovered: ${command}`
						).toBe(true);
					}
					return run === undefined ? [] : wholeFiles(run);
				})
		)
	);
}

const COMPUTED_IMPORTS: Readonly<Record<string, readonly string[]>> = {
	'.agents/skills/upstream-sync/scripts/load-boundary.ts': ['url'],
	'scripts/template-setup.ts': ['pathToFileURL(file.path).href']
};

function isFile(relative: string, root = REPOSITORY_ROOT): boolean {
	return statSync(path.join(root, relative), { throwIfNoEntry: false })?.isFile() ?? false;
}

function computedImports(file: string, text: string): string[] {
	const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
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

function sourcesImportedFrom(seeds: readonly string[], root = REPOSITORY_ROOT): string[] {
	const sources = new Set<string>();
	const pending = [...seeds];
	for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
		if (sources.has(file)) continue;
		sources.add(file);
		if (!file.endsWith('.ts')) continue;
		const text = readFileSync(path.join(root, file), 'utf8');
		for (const expression of computedImports(file, text)) {
			if (!(COMPUTED_IMPORTS[file] ?? []).includes(expression)) {
				throw new Error(`${file} imports the computed specifier ${expression}`);
			}
		}
		const fixture = file.startsWith(GENERATED_PROJECT_FIXTURES);
		for (const { fileName } of ts.preProcessFile(text, true, true).importedFiles) {
			if (!fileName.startsWith('.')) continue;
			const target = path.posix.join(path.posix.dirname(file), fileName.replace(/\?.*$/, ''));
			if (fixture && !target.startsWith(GENERATED_PROJECT_FIXTURES)) {
				throw new Error(`${file} imports ${fileName}, outside the generated project`);
			}
			const source = [target, target.replace(/\.js$/, '.ts'), `${target}.ts`].find((candidate) =>
				isFile(candidate, root)
			);
			if (source === undefined) throw new Error(`${file} imports ${fileName}, which is no file`);
			pending.push(source);
		}
	}
	return [...sources];
}

function inputsOf(tests: readonly GuardedRootTest[]): string[] {
	const { tsconfig } = toolingConfig;
	if (tsconfig === undefined) throw new Error('vitest.tooling.config.ts names no tsconfig');
	const configs = [
		...new Set(tests.map((test) => TEST_FORMS[workspaceOf(Object.keys(TEST_FORMS), test)]!.config))
	];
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

describe('creator workflows', () => {
	it('starts the creator workflow and the Windows job on every input of the root tests they run', () => {
		expect(
			new Set([...CREATOR_WORKFLOW_TESTS, ...WINDOWS_JOB_TESTS, ...TEMPLATE_SETUP_TESTS])
		).toEqual(new Set(Object.keys(READ_FROM_THE_CHECKOUT)));
		const creator = parseYaml(
			read('.github/workflows/create-saas-starter.yml')
		) as WorkflowSteps & {
			on: { push: { paths: string[] }; pull_request: { paths: string[] } };
		};
		expect(rootTests(creator, CREATOR_STEP_CONDITIONS)).toEqual(CREATOR_WORKFLOW_TESTS);
		for (const input of inputsOf(CREATOR_WORKFLOW_TESTS)) {
			expect(isFile(input), `a file: ${input}`).toBe(true);
			expect(selects(creator.on.push.paths, input), `push: ${input}`).toBe(true);
			expect(selects(creator.on.pull_request.paths, input), `pull_request: ${input}`).toBe(true);
		}

		const windows = read('.github/workflows/windows-process-lifecycle.yml');
		const selectsWindows = windows.match(/^ {10}runner_pattern='([^']+)'$/m)?.[1];
		const runsTests = windows.match(/^ {10}test_pattern='([^']+)'$/m)?.[1];
		expect(
			rootTests(parseYaml(windows) as WorkflowSteps, WINDOWS_STEP_CONDITIONS).filter(
				(test) => test in READ_FROM_THE_CHECKOUT
			)
		).toEqual(WINDOWS_JOB_TESTS);
		expect(selectsWindows).toBeDefined();
		expect(runsTests).toBeDefined();
		for (const input of inputsOf(WINDOWS_JOB_TESTS)) {
			expect(new RegExp(selectsWindows!).test(input), `native runner: ${input}`).toBe(true);
			expect(new RegExp(runsTests!).test(input), `tests: ${input}`).toBe(true);
		}

		const templateSetup = parseYaml(
			read('.github/workflows/template-setup-windows.yml')
		) as WorkflowSteps & {
			on: { push: { paths: string[] }; pull_request: { paths: string[] } };
		};
		expect(rootTests(templateSetup, TEMPLATE_SETUP_STEP_CONDITIONS)).toEqual(TEMPLATE_SETUP_TESTS);
		for (const input of inputsOf(TEMPLATE_SETUP_TESTS)) {
			expect(isFile(input), `a file: ${input}`).toBe(true);
			expect(selects(templateSetup.on.push.paths, input), `push: ${input}`).toBe(true);
			expect(selects(templateSetup.on.pull_request.paths, input), `pull_request: ${input}`).toBe(
				true
			);
		}
	});

	it('requires the release gate test only on the entry with the release npm', () => {
		type Step = {
			uses?: string;
			run?: string;
			with?: Record<string, string>;
			env?: Record<string, string>;
		};
		const {
			verify,
			'release-gate': releaseGate,
			publish
		} = (
			parseYaml(read('.github/workflows/create-saas-starter.yml')) as {
				jobs: {
					verify: {
						strategy: { matrix: { include: Array<Record<string, unknown>> } };
						steps: Step[];
					};
					'release-gate': { steps: Step[] };
					publish: { steps: Step[] };
				};
			}
		).jobs;
		const required = verify.strategy.matrix.include.filter(
			(entry) => entry.release_gate_test !== undefined
		);
		// The release gate tests load tar and pacote from the npm bundled with Node,
		// so the required entry must run the Node the release jobs publish with.
		const nodeOf = (steps: Step[]) =>
			steps.find((step) => step.uses?.startsWith('actions/setup-node@'))?.with?.['node-version'];
		const releaseNode = nodeOf(publish.steps);

		expect(releaseNode).toBeDefined();
		expect(nodeOf(releaseGate.steps)).toBe(releaseNode);
		expect(required).toEqual([
			expect.objectContaining({ node: releaseNode, artifact: true, release_gate_test: 'required' })
		]);
		expect(
			verify.steps.find(
				(step) =>
					step.run ===
					'bun run test:root scripts/create-saas-starter.integration.test.ts scripts/create-saas-starter-layout.test.ts scripts/create-saas-starter-marker-format.test.ts scripts/create-saas-starter-release-gate.test.ts scripts/create-saas-starter-workflows.test.ts'
			)?.env
		).toEqual({ CREATE_SAAS_STARTER_RELEASE_GATE_TEST: '${{ matrix.release_gate_test }}' });
	});

	it('publishes only from the credential-isolated npm job after the release gate', () => {
		const source = read('.github/workflows/create-saas-starter.yml');
		expect(source).not.toMatch(/\bbun\s+publish\b/);
		expect(source).not.toMatch(/secrets\.\w*TOKEN|NODE_AUTH_TOKEN|NPM_TOKEN/);
		expectCredentialIsolatedRelease(parseYaml(source) as ReleaseWorkflow);
	});

	it.each([
		{ profiles: ['tests'] },
		{ profiles: ['tests', 'demo-a', 'demo-b'] },
		{ profiles: ['tests', 'demo-a', 'demo-b', 'docs'] }
	])('checks every combination of $profiles exactly once', ({ profiles }) => {
		const { include } = projectMatrix(profiles);
		expect(include).toHaveLength(2 ** profiles.length);
		const combinations = new Set<string>();
		for (const { omitted, suite } of include) {
			expect(omitted).toEqual(profiles.filter((name) => omitted.includes(name)));
			expect(suite).toBe(omitted.includes('tests') ? 'absent' : 'present');
			combinations.add(omitted.join(','));
		}
		expect(combinations.size).toBe(include.length);
	});

	it('checks the profiles of the pinned template through the recorded tarball before release', () => {
		const { jobs } = parseYaml(read('.github/workflows/create-saas-starter.yml')) as {
			jobs: Record<
				string,
				{
					needs?: string | string[];
					strategy?: { matrix: string };
					outputs?: { projects: string };
					steps: Array<{ run?: string }>;
				}
			>;
		};
		const generated = jobs['generated-project']!;
		const runs = generated.steps.map((step) => normalizedRun(step.run));

		expect(jobs['release-gate']!.needs).toContain('generated-project');
		expect(generated.needs).toBe('verify');
		expect(jobs.verify!.outputs?.projects).toBe('${{ steps.profiles.outputs.projects }}');
		expect(generated.strategy?.matrix).toBe('${{ fromJSON(needs.verify.outputs.projects) }}');
		expect(
			runs.find((run) => run?.includes('npx --yes --package "$tarball" create-saas-starter'))
		).toContain('sha256sum "$tarball"');
		expect(runs.slice(-5)).toEqual([
			'bun install --frozen-lockfile',
			'bun run check',
			'bun run lint',
			'bun run knip',
			'bun run --filter @repo/web build'
		]);
		const suiteCheck = runs.find((run) => run?.includes('playwright.config.ts'));
		const suitePaths = [...(suiteCheck ?? '').matchAll(/-[fe] ([^\s;]+)/g)].map(
			(match) => match[1]
		);
		expect(suitePaths).toEqual(['apps/web/playwright.config.ts', 'apps/web/playwright.config.ts']);
		expect(statSync(path.join(REPOSITORY_ROOT, suitePaths[0]!)).isFile()).toBe(true);
	});

	it('starts the creator only with a Bun it accepts, and builds a project with its minimum', () => {
		type BunStep = { uses?: string; run?: string; with?: Record<string, string> };
		type Job = { steps: BunStep[] };
		type VerifyJob = Job & { strategy: { matrix: { include: Array<{ bun?: string }> } } };
		const { verify, 'generated-project': generated } = (
			parseYaml(read('.github/workflows/create-saas-starter.yml')) as {
				jobs: { verify: VerifyJob; 'generated-project': Job };
			}
		).jobs;
		const setupBun = (job: Job) =>
			job.steps
				.filter((step) => step.uses?.startsWith('oven-sh/setup-bun@'))
				.map((step) => step.with);
		const root: { engines: { bun: string } } = JSON.parse(read('package.json'));
		const minimum = /^>=(\d+\.\d+\.\d+)$/.exec(root.engines.bun)?.[1];
		const [verifySetup] = setupBun(verify);
		const [creatorSetup, buildSetup] = setupBun(generated);
		const verifyBuns = verify.strategy.matrix.include.map((entry) => entry.bun);
		const buildBuns = projectMatrix(['tests']).include.map((entry) => entry.build_bun);

		const firstSetup = generated.steps.findIndex((step) =>
			step.uses?.startsWith('oven-sh/setup-bun@')
		);
		const creatorRun = generated.steps.findIndex((step) =>
			step.run?.includes('create-saas-starter app')
		);

		expect(minimum).toBeDefined();
		expect(firstSetup).toBeGreaterThanOrEqual(0);
		expect(creatorRun).toBeGreaterThan(firstSetup);
		expect(verifySetup).toMatchObject({
			'bun-version': '${{ matrix.bun }}',
			'bun-version-file': 'package.json'
		});
		expect(buildSetup).toMatchObject({ 'bun-version': '${{ matrix.build_bun }}' });
		expect(buildSetup?.['bun-version-file']).toMatch(/\/app\/package\.json$/);
		expect(verifyBuns).toContain(minimum);
		expect(buildBuns).toContain(minimum);
		for (const version of [...verifyBuns, creatorSetup?.['bun-version'], ...buildBuns]) {
			if (version) expect(() => assertSupportedBunVersion(version), version).not.toThrow();
		}
	});

	it('ends every creator install with an error before its job limit', () => {
		const { jobs } = parseYaml(read('.github/workflows/create-saas-starter.yml')) as {
			jobs: Record<string, { 'timeout-minutes': number; steps?: InstallStep[] }>;
		};
		const installs = Object.entries(jobs).flatMap(([id, job]) => {
			if (job.steps === undefined) return [];
			const steps = job.steps.filter(installsDependencies);
			const deadlines = steps.map((step) => step['timeout-minutes'] ?? job['timeout-minutes']);
			expect(
				deadlines.reduce((sum, minutes) => sum + minutes, 0),
				`install deadlines of ${id}`
			).toBeLessThan(job['timeout-minutes']);
			return steps;
		});

		expect(installs.filter((step) => !runsBunInstall(step)).length).toBeGreaterThan(0);
		for (const step of installs.filter(runsBunInstall)) {
			expect(step.env?.BUN_CONFIG_HTTP_IDLE_TIMEOUT, step.run).toBe('30');
		}
	});

	it('retries each verify install once on every row, into a clean destination, right after its first attempt', () => {
		const { steps } = (
			parseYaml(read('.github/workflows/create-saas-starter.yml')) as {
				jobs: { verify: { steps: InstallStep[] } };
			}
		).jobs.verify;
		const sequence = steps.slice(
			steps.findIndex(runsBunInstall),
			steps.findLastIndex(runsBunInstall) + 1
		);
		const shared = {
			shell: 'bash',
			env: sequence[0]?.env,
			'working-directory': undefined,
			'timeout-minutes': sequence[0]?.['timeout-minutes']
		};

		expect(sequence.map(installControls)).toEqual(
			VERIFY_INSTALLS.flatMap(({ id, modules, run }) => [
				{ ...shared, id, if: undefined, 'continue-on-error': true, run },
				{
					...shared,
					id: undefined,
					if: `steps.${id}.outcome == 'failure'`,
					'continue-on-error': undefined,
					run: `rm -rf ${modules} && ${run}`
				}
			])
		);
	});

	it('installs the frozen locks before static, unit and Windows checks', () => {
		const jobs = Object.fromEntries(
			['static-checks.yml', 'unit-tests.yml'].flatMap((file) =>
				Object.entries((parseYaml(read(`.github/workflows/${file}`)) as ReleaseWorkflow).jobs)
			)
		);
		const windowsLifecycle = read('.github/workflows/windows-process-lifecycle.yml');
		// Each job's first Bun command must install the frozen lock, so no check runs on a stale or rewritten one.
		// Jobs that read nothing postinstall generates may skip the install scripts.
		// A selection that decides whether the checks run imports Node built-ins only
		// (scripts/upstream-report-scope.contract.test.ts holds that), so it reads no lock.
		const preInstallSelections = new Set(['bun scripts/upstream-report-scope.ts']);
		const firstBunRuns = Object.entries(jobs).flatMap(([id, job]) => {
			const run = (job.steps ?? [])
				.map((step) => normalizedRun(step.run))
				.find(
					(command) =>
						command !== undefined && /^bunx? /m.test(command) && !preInstallSelections.has(command)
				);
			return run === undefined ? [] : [[id, run] as const];
		});

		expect(firstBunRuns.length).toBeGreaterThan(0);
		for (const [id, run] of firstBunRuns) {
			expect(run, id).toMatch(/^bun install --frozen-lockfile(?: --ignore-scripts)?$/);
		}
		expect(windowsLifecycle).toContain('packages/create-saas-starter/.*');
		expect(windowsLifecycle.match(/run: bun install .*/g)).toEqual([
			'run: bun install --frozen-lockfile --ignore-scripts'
		]);
		expect(windowsLifecycle).toContain(
			'run: bun run --cwd packages/create-saas-starter test:files test/process.test.ts test/lifecycle.test.ts'
		);
	});
});

describe('the inputs of a root test', () => {
	const FILES = {
		'scripts/query.ts': "export { value } from './value.ts?raw';\n",
		'scripts/value.ts': 'export const value = 1;\n',
		'scripts/template-setup.ts':
			"import { pathToFileURL } from 'node:url';\n" +
			'export const load = (file: { path: string }) => import(pathToFileURL(file.path).href);\n',
		'scripts/computed.ts': 'export const load = (name: string) => import(name);\n',
		'scripts/outside.ts': 'export const outside = 1;\n',
		'scripts/__fixtures__/template-setup/site.ts': "export * from './config/legal.ts';\n",
		'scripts/__fixtures__/template-setup/config/legal.ts': 'export const LEGAL = {};\n',
		'scripts/__fixtures__/template-setup/escape.ts': "export * from '../../outside.ts';\n"
	};
	let checkout = '';

	beforeAll(() => {
		checkout = mkdtempSync(path.join(tmpdir(), 'root-test-inputs-'));
		for (const [file, text] of Object.entries(FILES)) {
			mkdirSync(path.dirname(path.join(checkout, file)), { recursive: true });
			writeFileSync(path.join(checkout, file), text);
		}
	});
	afterAll(() => rmSync(checkout, { recursive: true, force: true }));

	it('walks a query import, a fixture import and a listed computed import', () => {
		expect(
			new Set(
				sourcesImportedFrom(
					[
						'scripts/query.ts',
						'scripts/template-setup.ts',
						'scripts/__fixtures__/template-setup/site.ts'
					],
					checkout
				)
			)
		).toEqual(
			new Set([
				'scripts/query.ts',
				'scripts/value.ts',
				'scripts/template-setup.ts',
				'scripts/__fixtures__/template-setup/site.ts',
				'scripts/__fixtures__/template-setup/config/legal.ts'
			])
		);
	});

	it.each([
		['scripts/computed.ts', 'scripts/computed.ts imports the computed specifier name'],
		[
			'scripts/__fixtures__/template-setup/escape.ts',
			'scripts/__fixtures__/template-setup/escape.ts imports ../../outside.ts, outside the generated project'
		]
	])('refuses the imports of %s', (seed, message) => {
		expect(() => sourcesImportedFrom([seed], checkout)).toThrow(message);
	});
});

describe('created project check', () => {
	const SETUP_VERSIONS = [2, 3, 4] as const;

	it('covers every setup version the creator reads', () => {
		const versions = SETUP_VERSIONS.map(String);
		expect(Object.keys(ARCHIVE_CONTRACTS)).toEqual(versions);
		expect(Object.keys(CREATED_PROJECT_INSTALLS)).toEqual(versions);
	});

	it.each(SETUP_VERSIONS)(
		'sets up and installs a project with tests as the creator does at setup version %i',
		(version) => {
			const options: ResolvedOptions = {
				directory: CREATED_PROJECT.slug,
				...CREATED_PROJECT,
				yes: true,
				trustTemplate: true,
				skipInstall: false,
				without: [],
				dryRun: false
			};
			expect(CREATED_PROJECT_SETUP).toEqual(setupArguments(options, version));
			expect(CREATED_PROJECT_INSTALLS[version]).toEqual(installSteps(version, false, true));
		}
	);
});

describe('release-due reminder', () => {
	const { jobs } = parseYaml(read('.github/workflows/create-saas-starter.yml')) as ReleaseWorkflow;
	const on = (event_name: string) => ({
		github: { event_name, ref: 'refs/heads/main', repository: 'stickerdaniel/saas-starter' }
	});
	const outcome = (success: boolean) => ({ success, failure: !success, cancelled: false });

	it('runs on main after every publish outcome and never for a pull request', () => {
		const condition = jobs['release-due']!.if;
		expect(jobs['release-due']!.needs).toEqual(['release-gate', 'publish']);
		for (const event of ['push', 'schedule', 'workflow_dispatch']) {
			expect(runsWhen(condition, on(event), outcome(true)), event).toBe(true);
			expect(runsWhen(condition, on(event), outcome(false)), event).toBe(true);
		}
		expect(runsWhen(condition, on('pull_request'), outcome(true))).toBe(false);
	});

	it('runs no release job on the daily schedule', () => {
		expect(runsWhen(jobs.verify!.if, on('schedule'), outcome(true))).toBe(false);
		const needsVerify = (id: string): boolean => {
			const needs = jobs[id]!.needs;
			return [needs ?? []].flat().some((need) => need === 'verify' || needsVerify(need));
		};
		const downstream = Object.keys(jobs).filter((id) => id !== 'release-due' && needsVerify(id));
		expect(downstream.sort()).toEqual([
			'generated-project',
			'github-release',
			'publish',
			'release-gate',
			'thanks'
		]);
		for (const id of downstream) expect(jobs[id]!.if ?? '', id).not.toMatch(/always\(\)/);
	});
});
