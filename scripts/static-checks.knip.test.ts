import { spawnSync } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
	APP_TYPES,
	BUN,
	CLI_TYPES,
	CONVEX_TYPES,
	KNIP,
	PRETTIER_README,
	TEMP_ROOT,
	configureFixtureGitIdentity,
	createRecorderShims,
	indexOfInvocation,
	knipRuns,
	knipRunsByDirectory,
	knipRunsIn,
	knipSuite,
	overlayIndexedSources,
	readCommandLog,
	readCommandRuns,
	runChecker,
	runFixtureGit,
	shellSingleQuote,
	stageRemoval,
	withKnipDirectories,
	type CanaryOutcome,
	type CheckerClone,
	type CommandInvocation,
	type CommandRun,
	type SharedKitState
} from './__fixtures__/static-checks/knip-harness';
import { sanitizedGitEnv } from '../packages/tooling/src/git-context';

/** The creator state the workspace layout expects: no root scripts, its own four in its manifest. */
const WORKSPACE_CREATOR = {
	rootScripts: [],
	childManifest:
		'{"name":"create-saas-starter","scripts":{"typecheck":"tsc --noEmit","test":"vitest run","build":"bun scripts/build.ts","test:packed":"bun scripts/test-packed.ts","knip":"knip"}}\n'
} as const;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PRETTIER_WRITE: CommandInvocation = {
	command: 'bun',
	args: [
		'prettier',
		'--write',
		'--ignore-unknown',
		'--',
		'README.md',
		'packages/tooling/src/test-executable.ts'
	]
};
const ESLINT_FIX: CommandInvocation = {
	command: 'bun',
	args: ['eslint', '--fix', 'packages/tooling/src/test-executable.ts']
};
const WINDOWS_LIFECYCLE_WORKFLOW = path.join(
	ROOT,
	'.github',
	'workflows',
	'windows-process-lifecycle.yml'
);
const WINDOWS_LIFECYCLE_DEPENDENCIES = [
	'package.json',
	'bun.lock',
	'packages/create-saas-starter/package.json',
	'packages/create-saas-starter/src/process.ts',
	'packages/create-saas-starter/test/lifecycle.test.ts',
	'apps/web/tsconfig.json',
	'tsconfig.tooling.json',
	'vitest.tooling.config.ts',
	'packages/tooling/src/vitest-settings.ts',
	'scripts/template-setup.ts',
	'scripts/template-setup.integration.test.ts',
	'scripts/__fixtures__/template-setup/package.json',
	'scripts/__fixtures__/template-setup/src/lib/content/legal-content-dates.ts',
	'apps/web/src/lib/content/legal-content-dates.ts',
	'apps/web/src/lib/content/legal-metadata.ts',
	'packages/product-config/src/config/legal.ts',
	'packages/product-config/src/config/site.ts',
	'README.md',
	'infra/product.ts',
	'packages/create-saas-starter/scripts/test-packed.ts',
	'knowledge-policy.config.ts',
	'.agents/skills/upstream-sync/layout/v3.ts',
	'packages/eslint-plugin/src/control-character-policy.js',
	'scripts/knowledge-policy/example.ts',
	'scripts/english-policy/example.ts',
	'apps/web/src/lib/i18n/language-codes.generated.js',
	'apps/web/scripts/dev-cloud.ts',
	'apps/web/scripts/dev-cloud.test.ts',
	'apps/web/scripts/dev-restart-files.ts',
	'scripts/dev-lockfile.test.ts',
	'packages/tooling/src/git-context.ts',
	'packages/tooling/src/git-context.test.ts',
	'packages/tooling/src/private-checkout.test.ts',
	'packages/tooling/src/private-checkout.ts',
	'scripts/static-checks.ts',
	'scripts/static-checks.test.ts',
	'scripts/static-checks.processes.test.ts',
	'scripts/static-checks.knip.test.ts',
	'scripts/static-checks.knip-cli.test.ts',
	'scripts/static-checks.knip-types.test.ts',
	'apps/web/scripts/svelte-kit-sync-lock.ts',
	'apps/web/scripts/svelte-kit-sync-lock.test.ts',
	'packages/backend/scripts/checkout-lock.ts',
	'packages/backend/scripts/checkout-lock.test.ts',
	'scripts/terminal-output.ts',
	'packages/tooling/src/test-executable.ts',
	'scripts/__fixtures__/static-checks/command-recorder.ts',
	'scripts/__fixtures__/static-checks/knip-harness.ts',
	'packages/tooling/src/windows-job.ts',
	'packages/tooling/src/windows-job-runner.ps1'
];
// A tracked TypeScript file that the local pre-push run passes to the mutating linters;
// with only Markdown input, the checker skips ESLint entirely.
const LINTED_SOURCE = 'packages/tooling/src/test-executable.ts';
const EVERY_KNIP_PROJECT = [
	'',
	'apps/web',
	'infra',
	'packages/backend',
	'packages/create-saas-starter',
	'packages/emails',
	'packages/eslint-plugin',
	'packages/product-config',
	'packages/tooling',
	'packages/ui'
];
const ELSEWHERE: CommandRun[] = [
	{ command: 'bun', args: ['svelte-kit', 'sync'], cwd: 'apps/web' },
	{ command: 'bun', args: ['run', 'knip', '--no-progress'], cwd: 'packages/tooling' },
	{ command: 'bun', args: ['scripts/build-emails.ts'], cwd: 'packages/emails' },
	{ command: 'bun', args: ['run', 'check'], cwd: 'packages/tooling' },
	{ ...APP_TYPES, cwd: 'apps/web' },
	{ command: 'bun', args: ['run', 'check:scripts'], cwd: 'apps/web' },
	{ command: 'bun', args: ['run', 'check:types'], cwd: 'packages/backend' },
	{ ...CONVEX_TYPES, cwd: 'packages/backend' },
	{ command: 'bun', args: ['run', 'check'], cwd: 'packages/ui' },
	{ command: 'bun', args: ['run', 'check'], cwd: 'packages/emails' },
	{ command: 'bun', args: ['run', 'check'], cwd: 'packages/product-config' },
	{ command: 'bun', args: ['scripts/check-autumn-config.ts'], cwd: 'apps/web' }
];
const AT_ROOT: CommandInvocation[] = [];
const WINDOWS_LIFECYCLE_INSTALLS = ['run: bun install --frozen-lockfile --ignore-scripts'];
const WINDOWS_LIFECYCLE_VITEST = 'bun run test:root';
const STANDALONE_CONFIG = '--config vitest.tooling.config.ts';

/**
 * Every line of a workflow with the command `bun install`, without its indentation and list
 * marker. The two words may have any run of blanks between them; this is no shell parser.
 */
const installLines = (workflow: string) =>
	workflow
		.split('\n')
		.filter((line) => /\bbun[ \t]+install\b/.test(line))
		.map((line) => line.trim().replace(/^- /, ''));

/** The command behind a runner: the package script of `bun run <script>`, else the runner itself. */
const runnerCommand = (runner: string, scripts: Record<string, string | undefined>) => {
	const script = runner.match(/^bun run (\S+)$/)?.[1];
	return script === undefined ? runner : scripts[script];
};

interface WorkflowSelectorOutcome {
	status: number | null;
	output: string;
	values: Record<string, string>;
}

function windowsLifecycleRunnerScript(workflow: string): string {
	const script = workflow.match(
		/^ {6}- name: Select runner\n[\s\S]*?^ {8}run: \|\n([\s\S]*?)^ {2}lifecycle:/m
	)?.[1];
	if (!script) throw new Error('Windows lifecycle runner script was not found.');
	return script.replace(/^ {10}/gm, '').trimEnd();
}

function runWindowsLifecycleSelectorFixture(
	pages: unknown,
	changedFiles: string,
	apiStatus = 0
): WorkflowSelectorOutcome {
	const directory = mkdtempSync(path.join(TEMP_ROOT, 'windows-lifecycle-'));
	const outputPath = path.join(directory, 'github-output');
	const gh = path.join(directory, 'gh');
	writeFileSync(
		gh,
		'#!/bin/sh\nprintf \'%s\\n\' "$WINDOWS_LIFECYCLE_API_RESPONSE"\nexit "$WINDOWS_LIFECYCLE_API_STATUS"\n'
	);
	chmodSync(gh, 0o755);
	try {
		const workflow = readFileSync(WINDOWS_LIFECYCLE_WORKFLOW, 'utf8');
		const result = spawnSync(
			'bash',
			['-e', '-o', 'pipefail', '-c', windowsLifecycleRunnerScript(workflow)],
			{
				env: {
					...sanitizedGitEnv(),
					PATH: `${directory}${path.delimiter}${process.env.PATH ?? ''}`,
					EVENT_NAME: 'pull_request',
					PR_NUMBER: '897',
					CHANGED_FILES: changedFiles,
					GITHUB_REPOSITORY: 'example/fixture',
					GITHUB_OUTPUT: outputPath,
					WINDOWS_LIFECYCLE_API_RESPONSE: JSON.stringify(pages),
					WINDOWS_LIFECYCLE_API_STATUS: String(apiStatus)
				},
				encoding: 'utf8'
			}
		);
		const values = existsSync(outputPath)
			? Object.fromEntries(
					readFileSync(outputPath, 'utf8')
						.trim()
						.split('\n')
						.filter(Boolean)
						.map((line) => {
							const separator = line.indexOf('=');
							return [line.slice(0, separator), line.slice(separator + 1)];
						})
				)
			: {};
		return {
			status: result.status,
			output: `${result.stdout}${result.stderr}`,
			values
		};
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}

function rootIndexSnapshot(): string {
	const result = spawnSync('git', ['diff', '--cached', '--raw', '-z'], {
		cwd: ROOT,
		env: sanitizedGitEnv(),
		encoding: 'utf8'
	});
	if (result.status !== 0) throw new Error(`Root index snapshot failed: ${result.stderr}`);
	return result.stdout;
}

function stageReadme(checkout: CheckerClone): void {
	const readme = path.join(checkout.repository, 'README.md');
	writeFileSync(readme, `${readFileSync(readme, 'utf8')}\n`);
	const staged = spawnSync('git', ['add', '--', 'README.md'], {
		cwd: checkout.repository,
		env: sanitizedGitEnv(),
		encoding: 'utf8'
	});
	if (staged.status !== 0) throw new Error(`Fixture staging failed: ${staged.stderr}`);
	// Seeding the creator state rewrites tracked files and invalidates their index stat data.
	// Refresh it before the checker fingerprints the index, so Git cannot rewrite those fields
	// midway through the run.
	const refreshed = spawnSync('git', ['status', '--porcelain=v1', '--untracked-files=all'], {
		cwd: checkout.repository,
		env: sanitizedGitEnv(),
		encoding: 'utf8'
	});
	if (refreshed.status !== 0) throw new Error(`Fixture index refresh failed: ${refreshed.stderr}`);
	const names = spawnSync('git', ['diff', '--cached', '--name-only', '-z'], {
		cwd: checkout.repository,
		env: sanitizedGitEnv(),
		encoding: 'utf8'
	});
	if (names.status !== 0 || names.stdout !== 'README.md\0') {
		throw new Error(`Unexpected fixture index: ${names.stdout}${names.stderr}`);
	}
}

function stageDeletionOnly(checkout: CheckerClone): void {
	const relative = 'scripts/__fixtures__/static-checks/deletion-only.md';
	const fixture = path.join(checkout.repository, relative);
	writeFileSync(fixture, 'Fixture deleted only from the private test repository.\n');
	runFixtureGit(checkout.repository, ['add', '--', relative]);
	configureFixtureGitIdentity(checkout.repository);
	runFixtureGit(checkout.repository, [
		'commit',
		'--quiet',
		'--no-gpg-sign',
		'-m',
		'Add deletion-only fixture',
		'--',
		relative
	]);
	rmSync(fixture);
	runFixtureGit(checkout.repository, ['add', '-u', '--', relative]);
}

function replaceCompatWithRecorder(checkout: CheckerClone): void {
	writeFileSync(
		path.join(checkout.repository, 'scripts', 'convex-consumer-compat.ts'),
		`import { appendFileSync } from 'node:fs';

const logPath = process.env.STATIC_CHECKS_COMMAND_LOG;
if (!logPath) throw new Error('Static-check command log is not configured.');
appendFileSync(
	logPath,
	JSON.stringify({ command: 'compat', args: process.argv.slice(2), cwd: process.cwd() }) + '\\n'
);
`
	);
}

const suite = knipSuite();
const { createCheckerClone, recorderEnv } = suite;
let checkerTemplateRepository: string;
let bunVersion: string;
let canary: CanaryOutcome;
let sharedKitStateBefore: SharedKitState;
let sharedKitStateAfter: SharedKitState;
let templateAppBeforeSeed: boolean;

beforeAll(() => {
	({
		checkerTemplateRepository,
		bunVersion,
		canary,
		sharedKitStateBefore,
		sharedKitStateAfter,
		templateAppBeforeSeed
	} = suite.setUp());
}, 120_000);

afterAll(() => suite.tearDown());

describe('checker template dependencies', () => {
	it('seeds SvelteKit output in the template and leaves this checkout unchanged', () => {
		const app = path.join(checkerTemplateRepository, 'apps/web', 'node_modules', '$app');
		expect(templateAppBeforeSeed).toBe(false);
		expect(lstatSync(app).isDirectory()).toBe(true);
		expect(realpathSync(path.join(app, 'tsconfig.json'))).toBe(
			path.join(
				realpathSync(checkerTemplateRepository),
				'apps/web',
				'node_modules',
				'$app',
				'tsconfig.json'
			)
		);
		expect(sharedKitStateBefore.directory).toBe(
			path.relative(checkerTemplateRepository, path.dirname(app))
		);
		expect(sharedKitStateAfter).toEqual(sharedKitStateBefore);
	});
});

describe('Windows lifecycle workflow coverage', () => {
	it.skipIf(process.platform === 'win32')(
		'fails the required check instead of skipping it when runner selection fails',
		() => {
			const workflow = readFileSync(WINDOWS_LIFECYCLE_WORKFLOW, 'utf8');
			const lifecycle = workflow.slice(workflow.indexOf('\n  lifecycle:\n'));
			expect(lifecycle).toMatch(/^ {4}if: \$\{\{ !cancelled\(\) \}\}$/m);
			const gate = lifecycle.split(/^ {6}- /m)[1]!;
			expect(gate).toContain('name: Require a runner selection');
			const script = gate
				.split('run: |\n')[1]!
				.split('\n')
				.map((line) => line.slice(10))
				.join('\n');
			for (const result of ['success', 'failure', 'cancelled', 'skipped', '']) {
				const outcome = spawnSync('bash', ['-e', '-c', script], {
					env: { PATH: process.env.PATH ?? '', RUNNER_RESULT: result },
					encoding: 'utf8'
				});
				expect(outcome.status, `runner result ${JSON.stringify(result)}`).toBe(
					result === 'success' ? 0 : 1
				);
			}
		}
	);
	it('runs only child steps when selected and the child manifest exists', () => {
		const steps = readFileSync(WINDOWS_LIFECYCLE_WORKFLOW, 'utf8')
			.split(/^ {6}- /m)
			.slice(1);
		const childCommands = [
			'bun run --cwd packages/create-saas-starter test:files test/process.test.ts test/lifecycle.test.ts'
		];
		for (const command of childCommands) {
			const step = steps.find((entry) => entry.includes(`run: ${command}\n`));
			expect(step).toBeDefined();
			expect(step).toContain(
				"if: steps.changes.outputs.run_tests == 'true' && hashFiles('packages/create-saas-starter/package.json') != ''"
			);
			const expression = step!.match(/^if: (.+)$/m)?.[1];
			for (const selected of [false, true])
				for (const present of [false, true]) {
					const actual =
						expression ===
							"steps.changes.outputs.run_tests == 'true' && hashFiles('packages/create-saas-starter/package.json') != ''" &&
						selected &&
						present;
					expect(actual, `${command}: selected=${selected}, present=${present}`).toBe(
						selected && present
					);
				}
		}
		for (const command of [
			'bun install --frozen-lockfile --ignore-scripts',
			'bun run test:root scripts/static-checks.knip.test.ts scripts/static-checks.knip-cli.test.ts scripts/static-checks.knip-types.test.ts'
		]) {
			const step = steps.find((entry) => entry.includes(`run: ${command}\n`));
			expect(step).toContain("if: steps.changes.outputs.run_tests == 'true'");
			expect(step).not.toContain('hashFiles(');
		}
	});
	it('runs every root Vitest command from the standalone tooling config', () => {
		// The application config bootstraps Varlock; these tests need no SvelteKit environment.
		const commands = (
			readFileSync(WINDOWS_LIFECYCLE_WORKFLOW, 'utf8').match(/^ +run: .+$/gm) ?? []
		).map((line) => line.trim().slice('run: '.length));
		const standalone = (command: string) => command.startsWith(`${WINDOWS_LIFECYCLE_VITEST} `);
		expect(commands.filter(standalone).length).toBeGreaterThan(0);
		expect(
			commands.filter(
				(command) => /^(?:bunx|bun(?: run)?) vitest\b/.test(command) && !standalone(command)
			)
		).toEqual([]);
		const { scripts } = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
			scripts: Record<string, string>;
		};
		expect(runnerCommand(WINDOWS_LIFECYCLE_VITEST, scripts)).toContain(STANDALONE_CONFIG);
	});
	it('lists every line of a workflow that installs dependencies', () => {
		expect(
			installLines(
				[
					'      - run: bun install',
					'        run: bun install --frozen-lockfile',
					'        run: bun  install',
					'          cd packages/app && bun\tinstall --ignore-scripts',
					'        run: bun installer',
					'        run: bunx vitest --run'
				].join('\n')
			)
		).toEqual([
			'run: bun install',
			'run: bun install --frozen-lockfile',
			'run: bun  install',
			'cd packages/app && bun\tinstall --ignore-scripts'
		]);
	});
	it('keeps push, pull-request, and native-runner dependencies aligned', () => {
		const workflow = readFileSync(WINDOWS_LIFECYCLE_WORKFLOW, 'utf8');
		const pushBlock = workflow.match(/^ {2}push:\n([\s\S]*?)^ {2}pull_request:/m)?.[1];
		const selectorPattern = workflow.match(/^ {10}runner_pattern='([^']+)'$/m)?.[1];
		const testPattern = workflow.match(/^ {10}test_pattern='([^']+)'$/m)?.[1];

		expect(pushBlock, 'push trigger').toBeDefined();
		expect(pushBlock).not.toContain('paths:');
		expect(selectorPattern, 'native runner selector').toBeDefined();
		expect(testPattern, 'test selector').toBeDefined();
		expect(workflow.match(/gh api/g)).toHaveLength(1);
		expect(workflow).toContain('gh api --paginate --slurp');
		expect(workflow).toContain('CHANGED_FILES: ${{ github.event.pull_request.changed_files }}');
		expect(workflow).toContain('SELECTED_RUN_TESTS: ${{ needs.runner.outputs.run_tests }}');
		expect(workflow).toContain("if ($env:SELECTED_RUN_TESTS -notin @('true', 'false')) {");
		expect(installLines(workflow)).toEqual(WINDOWS_LIFECYCLE_INSTALLS);
		expect(workflow).toContain(
			'run: bun run --cwd packages/create-saas-starter test:files test/process.test.ts test/lifecycle.test.ts'
		);

		const selectsWindows = new RegExp(selectorPattern!);
		const runsTests = new RegExp(testPattern!);
		for (const dependency of WINDOWS_LIFECYCLE_DEPENDENCIES) {
			expect(selectsWindows.test(dependency), `native runner: ${dependency}`).toBe(true);
			expect(runsTests.test(dependency), `tests: ${dependency}`).toBe(true);
		}
		expect(selectsWindows.test('.github/workflows/windows-process-lifecycle.yml')).toBe(false);
		expect(runsTests.test('.github/workflows/windows-process-lifecycle.yml')).toBe(true);
		expect(selectsWindows.test('docs/example.md')).toBe(false);
		expect(runsTests.test('docs/example.md')).toBe(false);
	});

	it.skipIf(process.platform === 'win32')(
		'selects Windows tests when a dependency is renamed to an irrelevant path',
		() => {
			const outcome = runWindowsLifecycleSelectorFixture(
				[
					[
						{
							filename: 'docs/renamed.md',
							previous_filename: 'apps/web/scripts/dev-cloud.ts'
						}
					]
				],
				'1'
			);

			expect(outcome.status, outcome.output).toBe(0);
			expect(outcome.output).toBe('');
			expect(outcome.values).toEqual({ label: 'windows-latest', run_tests: 'true' });
		}
	);

	it.skipIf(process.platform === 'win32')(
		'skips Windows tests for a complete irrelevant pull-request file list',
		() => {
			const outcome = runWindowsLifecycleSelectorFixture(
				[[{ filename: 'docs/first.md' }], [{ filename: 'docs/second.md' }]],
				'2'
			);

			expect(outcome.status, outcome.output).toBe(0);
			expect(outcome.output).toBe('');
			expect(outcome.values).toEqual({
				label: 'ubuntu-latest',
				run_tests: 'false'
			});
		}
	);

	it.skipIf(process.platform === 'win32')(
		'fails closed when the pull-request API file list is incomplete',
		() => {
			const outcome = runWindowsLifecycleSelectorFixture(
				[[{ filename: 'docs/only-returned-file.md' }]],
				'2'
			);

			expect(outcome.status, outcome.output).toBe(0);
			expect(outcome.values).toEqual({ label: 'windows-latest', run_tests: 'true' });
		}
	);

	it.skipIf(process.platform === 'win32').each([
		['an API failure', [[{ filename: 'docs/example.md' }]], '1', 23],
		['invalid pagination JSON', { filename: 'docs/example.md' }, '1', 0],
		['invalid changed-file metadata', [[{ filename: 'docs/example.md' }]], 'unknown', 0]
	] as const)('fails closed for %s', (_label, pages, changedFiles, apiStatus) => {
		const outcome = runWindowsLifecycleSelectorFixture(pages, changedFiles, apiStatus);

		expect(outcome.status, outcome.output).toBe(0);
		expect(outcome.values).toEqual({ label: 'windows-latest', run_tests: 'true' });
	});

	it.skipIf(process.platform === 'win32')(
		'combines complete pagination before selecting the runner and tests',
		() => {
			const outcome = runWindowsLifecycleSelectorFixture(
				[[{ filename: 'docs/example.md' }], [{ filename: 'apps/web/scripts/dev-cloud.test.ts' }]],
				'2'
			);

			expect(outcome.status, outcome.output).toBe(0);
			expect(outcome.output).toBe('');
			expect(outcome.values).toEqual({ label: 'windows-latest', run_tests: 'true' });
		}
	);
});

describe('indexed source overlay', () => {
	it('removes the old path and copies the new path for a staged indirect-source rename', () => {
		const directory = mkdtempSync(path.join(TEMP_ROOT, 'static-overlay-'));
		const source = path.join(directory, 'source');
		const checkout = path.join(directory, 'checkout');
		const oldRelative = 'scripts/english-policy/old-name.ts';
		const newRelative = 'scripts/english-policy/new-name.ts';
		const rootIndex = rootIndexSnapshot();
		mkdirSync(path.dirname(path.join(source, oldRelative)), { recursive: true });
		runFixtureGit(source, ['init', '--quiet']);
		writeFileSync(path.join(source, oldRelative), 'export const fixture = "old";\n');
		runFixtureGit(source, ['add', '--', oldRelative]);
		configureFixtureGitIdentity(source);
		runFixtureGit(source, ['commit', '--quiet', '--no-gpg-sign', '-m', 'Add overlay fixture']);
		const cloned = spawnSync(
			'git',
			['clone', '--quiet', '--local', '--no-hardlinks', source, checkout],
			{
				env: sanitizedGitEnv(),
				encoding: 'utf8'
			}
		);
		if (cloned.status !== 0) throw new Error(`Overlay fixture clone failed: ${cloned.stderr}`);
		renameSync(path.join(source, oldRelative), path.join(source, newRelative));
		writeFileSync(path.join(source, newRelative), 'export const fixture = "new";\n');
		runFixtureGit(source, ['add', '-A', '--', 'scripts/english-policy']);
		try {
			overlayIndexedSources(checkout, source);

			expect(existsSync(path.join(checkout, oldRelative))).toBe(false);
			expect(readFileSync(path.join(checkout, newRelative), 'utf8')).toBe(
				'export const fixture = "new";\n'
			);
			expect(rootIndexSnapshot()).toBe(rootIndex);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});
});

describe('Knip static-check CLI behavior', { concurrent: false }, () => {
	it('reports every failed step in one run and ends with the first failure', () => {
		const checkout = createCheckerClone();
		const eslint = { command: 'bun', args: ['eslint', LINTED_SOURCE] };
		const knip = { command: 'bun', args: ['run', 'knip', '--no-progress'] };
		const types = { command: 'bun', args: ['run', 'check'] };
		checkout.env.GITHUB_ACTIONS = 'false';
		checkout.env.STATIC_CHECKS_COMMAND_RESPONSE = JSON.stringify([
			{ ...eslint, status: 21, stdout: 'the lint error\n' },
			{ ...knip, status: 22, stdout: 'the unused export\n' },
			{ ...types, status: 23, stdout: 'the type error\n' }
		]);
		try {
			writeFileSync(path.join(checkout.repository, LINTED_SOURCE), 'export const fixture = 1;\n');
			const result = runChecker(checkout, ['--ci', LINTED_SOURCE]);
			const output = `${result.stdout}${result.stderr}`;

			expect(result.status, output).toBe(21);
			expect(result.stdout).toMatch(
				/the lint error[^]*the type error[^]*Autumn config[^]*Workspace graph[^]*the unused export/
			);
			expect(result.stderr).toMatch(/Failed: ESLint, Type checking, tooling knip\n$/);
			expect(output).not.toContain('All checks passed!');
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 45_000);

	it('runs every type project beside a failed one', () => {
		const checkout = createCheckerClone();
		checkout.env.STATIC_CHECKS_COMMAND_RESPONSE = JSON.stringify({
			...APP_TYPES,
			status: 24
		});
		try {
			const result = runChecker(checkout, ['--ci', '--scope', 'types']);
			const output = `${result.stdout}${result.stderr}`;

			expect(result.status, output).toBe(24);
			expect(result.stderr).toMatch(/Failed: Type checking\n$/);
			expect(
				readCommandRuns(checkout.env.STATIC_CHECKS_COMMAND_LOG!, checkout.repository)
			).toContainEqual({ command: 'bun', args: ['run', 'check'], cwd: 'packages/ui' });
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 45_000);

	it('propagates local Autumn validation failures without dispatching a remote preview', () => {
		const checkout = createCheckerClone();
		const validation = { command: 'bun', args: ['scripts/check-autumn-config.ts'] };
		checkout.env.STATIC_CHECKS_COMMAND_RESPONSE = JSON.stringify({
			...validation,
			status: 1,
			stderr: 'Invalid Autumn config\n'
		});
		try {
			const result = runChecker(checkout, ['--ci', '--scope', 'types']);
			const output = `${result.stdout}${result.stderr}`;
			const commands = readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!);
			expect(result.status, output).not.toBe(0);
			expect(commands).toContainEqual(validation);
			expect(commands.some((entry) => entry.args.includes('atmn'))).toBe(false);
			expect(output).toContain('Invalid Autumn config');
			expect(output).not.toContain('All checks passed!');
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 45_000);

	it('resolves the recorder through the name the checker spawns', () => {
		const directory = mkdtempSync(path.join(TEMP_ROOT, 'static-recorder-contract-'));
		const logPath = path.join(directory, 'commands.jsonl');
		const env = recorderEnv(logPath);
		try {
			const bun = spawnSync('bun', ['prettier', '--check', 'README.md'], {
				env,
				encoding: 'utf8'
			});
			const context = `Bun ${BUN} (${bunVersion}): ${bun.stdout}${bun.stderr}`;

			expect(bun.status, context).toBe(0);
			expect(readCommandLog(logPath), context).toEqual([
				{ command: 'bun', args: ['prettier', '--check', 'README.md'] }
			]);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	it('answers the same command differently in the root and in a child directory', () => {
		const directory = mkdtempSync(path.join(TEMP_ROOT, 'static-recorder-directories-'));
		const repository = path.join(directory, 'repository');
		const child = path.join(repository, 'nested');
		const alias = path.join(directory, 'alias');
		const logPath = path.join(directory, 'commands.jsonl');
		const env = recorderEnv(logPath, alias);
		const knip: CommandInvocation = { command: 'bun', args: ['run', 'knip', '--no-progress'] };
		env.STATIC_CHECKS_COMMAND_RESPONSE = JSON.stringify([
			{ ...knip, cwd: 'nested', status: 24 },
			{ ...knip, cwd: '', status: 23 }
		]);
		try {
			mkdirSync(child, { recursive: true });
			symlinkSync(repository, alias, process.platform === 'win32' ? 'junction' : 'dir');
			const results = [repository, child].map((cwd) =>
				spawnSync(knip.command, knip.args, { cwd, env, encoding: 'utf8' })
			);
			const runs = readCommandRuns(logPath, alias);
			const context = results.map(({ stdout, stderr }) => `${stdout}${stderr}`).join('\n');

			expect(
				results.map(({ status }) => status),
				context
			).toEqual([23, 24]);
			expect(runs).toEqual([
				{ ...knip, cwd: '' },
				{ ...knip, cwd: 'nested' }
			]);
			expect(indexOfInvocation(runs, { ...knip, cwd: 'nested' })).toBe(1);
			expect(indexOfInvocation(runs, knip)).toBe(0);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	it('reads each Knip run with its directory in both Bun forms', () => {
		const directory = mkdtempSync(path.join(TEMP_ROOT, 'static-knip-runs-'));
		const repository = path.join(directory, 'repository');
		const child = path.join(repository, 'nested');
		const logPath = path.join(directory, 'commands.jsonl');
		try {
			mkdirSync(child, { recursive: true });
			writeFileSync(
				logPath,
				[
					{ args: ['run', 'knip', '--no-progress'], cwd: child },
					{ args: ['knip', '--no-progress'], cwd: child },
					{ args: ['run', 'knip', '--unexpected'], cwd: child },
					{ args: ['run', '--cwd', 'nested', 'knip', '--no-progress'], cwd: repository }
				]
					.map((record) => `${JSON.stringify({ command: 'bun', ...record })}\n`)
					.join('')
			);
			const checkout: CheckerClone = {
				directory,
				repository,
				env: { STATIC_CHECKS_COMMAND_LOG: logPath }
			};

			expect(knipRuns(checkout)).toEqual([
				{ command: 'bun', args: ['knip', '--no-progress'], cwd: 'nested' },
				{ command: 'bun', args: ['knip', '--no-progress'], cwd: 'nested' },
				{ command: 'bun', args: ['knip', '--unexpected'], cwd: 'nested' },
				{ command: 'bun', args: ['knip', '--no-progress'], cwd: 'nested' }
			]);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	it('rejects a response with a directory when the recorder has no root', () => {
		const directory = mkdtempSync(path.join(TEMP_ROOT, 'static-recorder-rootless-'));
		const env = recorderEnv(path.join(directory, 'commands.jsonl'));
		env.STATIC_CHECKS_COMMAND_RESPONSE = JSON.stringify({ ...KNIP, cwd: '', status: 23 });
		try {
			const result = spawnSync(KNIP.command, KNIP.args, { cwd: directory, env, encoding: 'utf8' });

			expect(result.status, `${result.stdout}${result.stderr}`).toBe(78);
			expect(result.stderr).toContain(
				'A static-check command response sets cwd, but STATIC_CHECKS_COMMAND_ROOT is not set.'
			);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	it.skipIf(process.platform === 'win32')(
		'preserves argv through a Bun alias whose path contains spaces and quotes',
		() => {
			const directory = mkdtempSync(path.join(TEMP_ROOT, "static bun alias 'quoted' "));
			const aliasDirectory = path.join(directory, "bun alias 'quoted'");
			const shims = path.join(directory, 'shims');
			const logPath = path.join(directory, 'commands.jsonl');
			mkdirSync(aliasDirectory);
			mkdirSync(shims);
			const bunAlias = path.join(aliasDirectory, 'bun executable');
			symlinkSync(BUN, bunAlias);
			createRecorderShims(shims, bunAlias);
			const env = {
				...sanitizedGitEnv(),
				PATH: `${shims}${path.delimiter}${process.env.PATH ?? ''}`,
				STATIC_CHECKS_COMMAND_LOG: logPath,
				STATIC_CHECKS_COMMAND_RESPONSE: JSON.stringify({ ...PRETTIER_README, status: 23 })
			};
			try {
				const result = spawnSync('bun', PRETTIER_README.args, { env, encoding: 'utf8' });
				const output = `${result.stdout}${result.stderr}`;

				expect(result.status, output).toBe(23);
				expect(readCommandLog(logPath), output).toEqual([PRETTIER_README]);
			} finally {
				rmSync(directory, { recursive: true, force: true });
			}
		}
	);

	it('propagates a recorded formatter failure through the real CLI boundary', () => {
		expect(canary.status, canary.output).toBe(23);
		expect(canary.log).toEqual([PRETTIER_README]);
		expect(canary.output).toContain(
			'Command failed: bun prettier --check --ignore-unknown -- README.md'
		);
		expect(canary.output).not.toContain('All checks passed!');
	});

	it('keeps knip out of a successful format scope', () => {
		const checkout = createCheckerClone();
		try {
			const result = runChecker(checkout, ['--ci', '--scope', 'format', 'README.md']);
			const output = `${result.stdout}${result.stderr}`;

			expect(result.status, output).toBe(0);
			expect(readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!)).toEqual([PRETTIER_README]);
			expect(knipRuns(checkout)).toEqual([]);
			expect(output).toContain('All checks passed!');
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 30_000);

	it.each([
		['the full CI gate', ['--ci'], undefined, EVERY_KNIP_PROJECT],
		['the full-project knip scope', ['--ci', '--scope', 'knip'], undefined, EVERY_KNIP_PROJECT],
		['a named file', ['--ci', 'README.md'], undefined, ['']],
		['a named deploy stack file', ['--ci', 'infra/stage.ts'], undefined, ['', 'infra']],
		['a nonempty files-from stream', ['--ci', '--files-from', '-'], 'README.md\0', ['']]
	] as const)(
		'runs each selected Knip project once in %s',
		(_label, args, input, directories) => {
			const checkout = createCheckerClone();
			try {
				const result = runChecker(checkout, [...args], input);
				const output = `${result.stdout}${result.stderr}`;

				expect(result.status, output).toBe(0);
				expect(knipRunsByDirectory(checkout)).toEqual(knipRunsIn(directories));
				expect(output).toContain('All checks passed!');
			} finally {
				rmSync(checkout.directory, { recursive: true, force: true });
			}
		},
		45_000
	);

	it('runs knip once in a local pre-push file run', () => {
		const checkout = createCheckerClone();
		// The documented pre-push invocation is `static-checks.ts <changed files>`: without --ci
		// and without CI in the environment. Only this case distinguishes the actual condition
		// `mode !== 'staged'` from a CI-only gate.
		delete checkout.env.CI;
		checkout.env.STATIC_CHECKS_COMMAND_RESPONSE = JSON.stringify([
			{ ...PRETTIER_WRITE, status: 0, delayMs: 300 },
			{ ...ESLINT_FIX, status: 0, delayMs: 300 }
		]);
		try {
			const result = runChecker(checkout, ['README.md', LINTED_SOURCE]);
			const output = `${result.stdout}${result.stderr}`;
			const log = readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!);
			const runs = withKnipDirectories(
				readCommandRuns(checkout.env.STATIC_CHECKS_COMMAND_LOG!, checkout.repository)
			);
			const directories = ['', 'packages/tooling'];

			expect(result.status, output).toBe(0);
			expect(knipRunsByDirectory(checkout)).toEqual(knipRunsIn(directories));
			// The second name resolved through PATH: only this case actually dispatches misspell and
			// proves that resolution does not work merely for bun.
			expect(log).toContainEqual({
				command: 'misspell',
				args: ['-error', 'README.md', LINTED_SOURCE]
			});

			// Outside --ci, Prettier (--write) and ESLint (--fix) write to the worktree. Delayed
			// recorders append only when those processes complete, so this compares completion rather
			// than start order. Knip must observe both completions before it reads the dependency graph.
			// Read-only checks may follow, so there is no contract that Knip is the final step.
			expect(log, JSON.stringify(log)).toContainEqual(PRETTIER_WRITE);
			expect(log, JSON.stringify(log)).toContainEqual(ESLINT_FIX);
			for (const knip of knipRunsIn(directories)) {
				expect(indexOfInvocation(runs, knip)).toBeGreaterThan(
					indexOfInvocation(runs, PRETTIER_WRITE)
				);
				expect(indexOfInvocation(runs, knip)).toBeGreaterThan(indexOfInvocation(runs, ESLINT_FIX));
			}
			expect(output).toContain('All checks passed!');
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 45_000);

	it.each([
		{ changed: 'eslint.config.js', status: 23 },
		{ changed: 'eslint/rules/no-test-in-loop.js', status: 23 },
		{ changed: 'packages/eslint-plugin/src/effect-scope.js', status: 23 },
		{ changed: LINTED_SOURCE, status: 0 }
	])(
		'exits $status for $changed when an unnamed file breaks an ESLint rule',
		({ changed, status }) => {
			const checkout = createCheckerClone();
			delete checkout.env.CI;
			checkout.env.STATIC_CHECKS_COMMAND_RESPONSE = JSON.stringify({
				command: 'bun',
				args: ['eslint', '.', '--concurrency', '2'],
				status: 23
			});
			try {
				const file = path.join(checkout.repository, changed);
				mkdirSync(path.dirname(file), { recursive: true });
				writeFileSync(file, 'export default [];\n');
				const result = runChecker(checkout, ['--scope', 'lint', changed]);
				expect(result.status, `${result.stdout}${result.stderr}`).toBe(status);
			} finally {
				rmSync(checkout.directory, { recursive: true, force: true });
			}
		},
		45_000
	);

	it('runs knip once in a local full-project run', () => {
		const checkout = createCheckerClone();
		// The documented local full-project run: no arguments, no --ci, and no CI in the
		// environment. Only this case distinguishes `mode !== 'staged'` from a guard that also
		// requires `ciMode` or `mode === 'files'`.
		delete checkout.env.CI;
		try {
			const result = runChecker(checkout, []);
			const output = `${result.stdout}${result.stderr}`;

			expect(result.status, output).toBe(0);
			expect(knipRunsByDirectory(checkout)).toEqual(knipRunsIn(EVERY_KNIP_PROJECT));
			expect(output).toContain('All checks passed!');
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 60_000);

	it('keeps knip out of the types scope', () => {
		const checkout = createCheckerClone();
		try {
			const result = runChecker(checkout, ['--ci', '--scope', 'types']);
			const output = `${result.stdout}${result.stderr}`;
			const runs = readCommandRuns(checkout.env.STATIC_CHECKS_COMMAND_LOG!, checkout.repository);
			const directoryOf = (args: string) =>
				runs.filter((run) => run.args.join(' ') === args).map((run) => run.cwd);

			expect(result.status, output).toBe(0);
			expect(knipRuns(checkout)).toEqual([]);
			expect(directoryOf('run check:skills')).toEqual(['']);
			expect(directoryOf('run check:scripts')).toEqual(['', 'apps/web']);
			expect(output).toContain('All checks passed!');
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 45_000);

	it('routes creator files only through the dedicated CLI type project', () => {
		const checkout = createCheckerClone();
		try {
			const result = runChecker(checkout, [
				'--ci',
				'--scope',
				'types',
				'packages/create-saas-starter/src/options.ts'
			]);
			const output = `${result.stdout}${result.stderr}`;
			const log = readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!);

			expect(result.status, output).toBe(0);
			expect(
				log.filter((invocation) => JSON.stringify(invocation) === JSON.stringify(CLI_TYPES))
			).toEqual([CLI_TYPES]);
			expect(log.some((invocation) => invocation.args[0] === 'svelte-check')).toBe(false);
			expect(output).toContain('create-saas-starter type checking');
			expect(output).toContain('All checks passed!');
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 45_000);

	it('propagates a creator typecheck failure', () => {
		const checkout = createCheckerClone();
		checkout.env.STATIC_CHECKS_COMMAND_RESPONSE = JSON.stringify({
			...CLI_TYPES,
			cwd: 'packages/create-saas-starter',
			status: 25
		});
		try {
			const result = runChecker(checkout, [
				'--ci',
				'--scope',
				'types',
				'packages/create-saas-starter/tsconfig.json'
			]);
			const output = `${result.stdout}${result.stderr}`;

			expect(result.status, output).toBe(25);
			expect(
				readCommandRuns(checkout.env.STATIC_CHECKS_COMMAND_LOG!, checkout.repository)
			).toContainEqual({ ...CLI_TYPES, cwd: 'packages/create-saas-starter' });
			expect(output).toContain('Command failed: bun run typecheck');
			expect(output).not.toContain('All checks passed!');
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 45_000);

	it('dispatches compat through process.execPath without running knip', () => {
		const checkout = createCheckerClone();
		delete checkout.env.CI;
		delete checkout.env.CONVEX_COMPAT_BASE;
		try {
			replaceCompatWithRecorder(checkout);
			const result = runChecker(checkout, ['--scope', 'compat']);
			const output = `${result.stdout}${result.stderr}`;

			expect(result.status, output).toBe(0);
			expect(readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!)).toEqual([
				{ command: 'compat', args: [] }
			]);
			expect(knipRuns(checkout)).toEqual([]);
			expect(output).toContain('All checks passed!');
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 30_000);

	it('keeps knip out of a genuinely nonempty staged lint run', () => {
		const checkout = createCheckerClone();
		try {
			stageReadme(checkout);
			const result = runChecker(checkout, ['--staged', '--scope', 'lint']);
			const output = `${result.stdout}${result.stderr}`;

			expect(result.status, output).toBe(0);
			expect(knipRuns(checkout)).toEqual([]);
			expect(output).toContain('All checks passed!');
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 45_000);

	describe('output of a staged lint run', () => {
		const ESLINT = { command: 'bun', args: ['eslint', LINTED_SOURCE] };
		const OXLINT = ['oxlint', '--format', 'unix'];
		const OXLINT_ERRORS = { command: 'bun', args: [...OXLINT, '--quiet'] };
		const OXLINT_FILES = {
			command: 'bun',
			args: [...OXLINT, '--no-error-on-unmatched-pattern', '--', LINTED_SOURCE]
		};

		function runStaged(...responses: object[]) {
			const checkout = createCheckerClone();
			try {
				writeFileSync(path.join(checkout.repository, LINTED_SOURCE), 'export const fixture = 1;\n');
				runFixtureGit(checkout.repository, ['add', '--', LINTED_SOURCE]);
				checkout.env.STATIC_CHECKS_COMMAND_RESPONSE = JSON.stringify(responses);
				// Every step on Actions prints the markers that stop workflow commands. A commit runs
				// on a developer's machine.
				checkout.env.GITHUB_ACTIONS = 'false';
				return runChecker(checkout, ['--staged', '--scope', 'lint']);
			} finally {
				rmSync(checkout.directory, { recursive: true, force: true });
			}
		}

		it('is one line when no step reports anything', () => {
			const result = runStaged();
			expect(result.status, result.stderr).toBe(0);
			expect(result.stderr).toBe('');
			expect(result.stdout).toBe('All checks passed! 1 staged file(s) (lint)\n');
		}, 45_000);

		it('keeps every warning about a staged file', () => {
			const result = runStaged(
				{ ...ESLINT, status: 0, stdout: `${LINTED_SOURCE}: eslint warning\n` },
				{ ...OXLINT_FILES, status: 0, stdout: `${LINTED_SOURCE}: oxlint warning\n` }
			);
			expect(result.status, result.stderr).toBe(0);
			expect(result.stdout).toBe(
				`7. ESLint\n${LINTED_SOURCE}: eslint warning\n` +
					`8. oxlint\n${LINTED_SOURCE}: oxlint warning\n` +
					'All checks passed! 1 staged file(s) (lint)\n'
			);
		}, 45_000);

		it.each([
			['ESLint', '7. ESLint', ESLINT],
			['oxlint in any file of the project', '8. oxlint', OXLINT_ERRORS]
		])(
			'starts with the error of %s',
			(_check, title, command) => {
				const result = runStaged({ ...command, status: 1, stdout: 'the lint error\n' });
				expect(result.status, result.stderr).toBe(1);
				expect(result.stdout).toBe(`${title}\nthe lint error\n`);
				expect(result.stderr).toBe(`Command failed: bun ${command.args.join(' ')}\n`);
			},
			45_000
		);
	});

	it.each(['unset', 'unspecified'])(
		'rejects a literal %s clean driver before staged checker dispatch',
		(driver) => {
			const checkout = createCheckerClone();
			try {
				const filter = path.join(checkout.directory, 'clean-filter.ts');
				writeFileSync(
					filter,
					'process.stdout.write((await Bun.stdin.text()).replace("= 1", "= )"));\n'
				);
				runFixtureGit(checkout.repository, [
					'config',
					`filter.${driver}.clean`,
					`${shellSingleQuote(BUN.replaceAll('\\', '/'))} ${shellSingleQuote(filter.replaceAll('\\', '/'))}`
				]);
				runFixtureGit(checkout.repository, ['config', `filter.${driver}.required`, 'true']);
				writeFileSync(path.join(checkout.repository, LINTED_SOURCE), 'export const fixture = 1;\n');
				const attributes = path.join(checkout.repository, '.gitattributes');
				writeFileSync(
					attributes,
					`${readFileSync(attributes, 'utf8')}\n${LINTED_SOURCE} filter=${driver}\n`
				);
				runFixtureGit(checkout.repository, ['add', '--', '.gitattributes', LINTED_SOURCE]);
				const staged = spawnSync('git', ['show', `:${LINTED_SOURCE}`], {
					cwd: checkout.repository,
					env: sanitizedGitEnv(),
					encoding: 'utf8'
				});
				expect(staged.status, staged.stderr).toBe(0);
				expect(staged.stdout).toContain('= )');
				const indexPath = path.join(checkout.repository, '.git', 'index');
				const indexBefore = readFileSync(indexPath);

				const result = runChecker(checkout, ['--staged', '--scope', 'lint']);
				const output = `${result.stdout}${result.stderr}`;
				expect(result.status, output).not.toBe(0);
				expect(output).toContain('Git content transformations are unsupported');
				expect(output).toContain('Disable filter, ident and working-tree-encoding');
				expect(readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!)).toEqual([]);
				expect(readFileSync(indexPath)).toEqual(indexBefore);
			} finally {
				rmSync(checkout.directory, { recursive: true, force: true });
			}
		},
		45_000
	);

	it('checks staged content protected by a disabled filter override', () => {
		const checkout = createCheckerClone();
		try {
			const attributes = path.join(checkout.repository, '.gitattributes');
			writeFileSync(
				attributes,
				`${readFileSync(attributes, 'utf8')}\n*.ts filter=unset\n${LINTED_SOURCE} -filter\n`
			);
			writeFileSync(path.join(checkout.repository, LINTED_SOURCE), 'export const fixture = 1;\n');
			runFixtureGit(checkout.repository, ['add', '--', '.gitattributes', LINTED_SOURCE]);

			const result = runChecker(checkout, ['--staged', '--scope', 'lint']);
			const output = `${result.stdout}${result.stderr}`;
			expect(result.status, output).toBe(0);
			expect(output).toContain('All checks passed!');
			expect(
				readCommandLog(checkout.env.STATIC_CHECKS_COMMAND_LOG!).some((command) =>
					command.args.includes(LINTED_SOURCE)
				)
			).toBe(true);
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 45_000);

	it('keeps knip out when a nonempty staged change leaves no final index inputs', () => {
		const checkout = createCheckerClone();
		const rootIndex = rootIndexSnapshot();
		try {
			stageDeletionOnly(checkout);
			const changes = spawnSync('git', ['diff', '--cached', '--name-status', '--no-renames'], {
				cwd: checkout.repository,
				env: sanitizedGitEnv(),
				encoding: 'utf8'
			});
			const inputs = spawnSync(
				'git',
				['diff', '--cached', '--name-only', '--diff-filter=d', '-z'],
				{ cwd: checkout.repository, env: sanitizedGitEnv(), encoding: 'utf8' }
			);
			expect(changes.status, changes.stderr).toBe(0);
			expect(changes.stdout).toContain('D\t');
			expect(inputs.status, inputs.stderr).toBe(0);
			expect(inputs.stdout).toBe('');

			const result = runChecker(checkout, ['--staged', '--scope', 'lint']);
			const output = `${result.stdout}${result.stderr}`;

			expect(result.status, output).toBe(0);
			expect(knipRuns(checkout)).toEqual([]);
			expect(output).toContain('staged changes only delete paths absent from the final index');
			expect(rootIndexSnapshot()).toBe(rootIndex);
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 30_000);

	// The type checks read the whole project, so a path that left the index must still start
	// them: removing an imported module breaks its importers without leaving a file to route.
	it.each([
		[
			'deleting an imported module',
			'apps/web/src/lib/billing/checkout-result.ts',
			undefined,
			APP_TYPES,
			'apps/web'
		],
		[
			'renaming a module to a non-source name',
			'apps/web/src/lib/billing/checkout-result.ts',
			'docs/checkout-result.txt',
			APP_TYPES,
			'apps/web'
		],
		[
			'deleting a Convex module',
			'packages/backend/confect/constants.ts',
			undefined,
			CONVEX_TYPES,
			'packages/backend'
		]
	] as const)(
		'fails a staged type run when %s breaks the project typecheck',
		(_label, source, destination, typecheck, cwd) => {
			const checkout = createCheckerClone();
			checkout.env.STATIC_CHECKS_COMMAND_RESPONSE = JSON.stringify({
				...typecheck,
				cwd,
				status: 1
			});
			try {
				stageRemoval(checkout, source, destination);
				const result = runChecker(checkout, ['--staged', '--scope', 'types']);
				const output = `${result.stdout}${result.stderr}`;

				expect(result.status, output).toBe(1);
				expect(output).toContain(`Command failed: bun ${typecheck.args.join(' ')}`);
				expect(output).not.toContain('All checks passed!');
			} finally {
				rmSync(checkout.directory, { recursive: true, force: true });
			}
		},
		45_000
	);
});

describe('subprocess working directories', { concurrent: false }, () => {
	function expectRunsElsewhere(runs: readonly CommandRun[], elsewhere: readonly CommandRun[]) {
		const outside = runs.filter((run) => run.cwd !== '');
		expect(outside).toHaveLength(elsewhere.length);
		expect(outside).toEqual(expect.arrayContaining([...elsewhere]));
	}

	function writeProbe(checkout: CheckerClone, relative: string, text: string): void {
		const file = path.join(checkout.repository, relative);
		mkdirSync(path.dirname(file), { recursive: true });
		writeFileSync(file, text);
	}

	it('runs every subprocess in its owner directory when started from a subdirectory', () => {
		const checkout = createCheckerClone();
		try {
			const result = spawnSync(
				BUN,
				[
					path.join(checkout.repository, 'scripts', 'static-checks.ts'),
					path.join(checkout.repository, LINTED_SOURCE)
				],
				{ cwd: path.join(checkout.repository, 'docs'), env: checkout.env, encoding: 'utf8' }
			);
			const output = `${result.stdout}${result.stderr}`;
			const runs = readCommandRuns(checkout.env.STATIC_CHECKS_COMMAND_LOG!, checkout.repository);

			expect(result.status, output).toBe(0);
			expect(runs.length).toBeGreaterThan(5);
			expectRunsElsewhere(runs, ELSEWHERE);
			expect(runs).toEqual(expect.arrayContaining(AT_ROOT));
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 60_000);

	it('compares the runs outside the root by count and membership', () => {
		const first: CommandRun = { command: 'bun', args: ['run', 'check'], cwd: 'packages/first' };
		const second: CommandRun = {
			command: 'bun',
			args: ['scripts/build.ts'],
			cwd: 'packages/second'
		};
		const runs = [{ ...KNIP, cwd: '' }, first, second];

		expectRunsElsewhere(runs, [second, first]);
		expect(() => expectRunsElsewhere(runs, [second])).toThrow();
		expect(() =>
			expectRunsElsewhere(runs, [first, { ...second, cwd: 'packages/third' }])
		).toThrow();
	});

	it('routes moved files and runs each subprocess in the directory its layout names', () => {
		const checkout = createCheckerClone('present', WORKSPACE_CREATOR);
		const backend = 'packages/backend/convex/probe.ts';
		const backendScript = 'packages/backend/scripts/probe.ts';
		const app = 'apps/web/src/probe.ts';
		const catalog = 'packages/product-config/src/i18n/de.json';
		writeProbe(checkout, backend, 'export const backendProbe = 1;\n');
		writeProbe(checkout, backendScript, 'export const backendScriptProbe = 1;\n');
		writeProbe(checkout, app, 'export const appProbe = 1;\n');
		writeProbe(checkout, catalog, '{}\n');
		mkdirSync(path.join(checkout.repository, 'packages', 'emails'), { recursive: true });
		try {
			const result = spawnSync(
				BUN,
				[
					path.join(checkout.repository, 'scripts/__fixtures__/static-checks/layout-driver.ts'),
					backend,
					backendScript,
					app,
					catalog
				],
				{ cwd: checkout.repository, env: checkout.env, encoding: 'utf8' }
			);
			const output = `${result.stdout}${result.stderr}`;
			const runs = readCommandRuns(checkout.env.STATIC_CHECKS_COMMAND_LOG!, checkout.repository);
			const directoryOf = (args: string) =>
				runs.filter((run) => run.args.join(' ') === args).map((run) => run.cwd);

			expect(result.status, output).toBe(0);
			expect(output).toMatch(/^ {2}convex {11}whole project$/m);
			expect(output).toMatch(/^ {2}banned-patterns {2}3 file\(s\)$/m);
			expect(output).toMatch(/^ {2}misspell {9}3 file\(s\)$/m);
			expect(directoryOf('run check:convex')).toEqual(['packages/backend']);
			expect(directoryOf('run check:types')).toEqual(['packages/backend']);
			expect(directoryOf('svelte-kit sync')).toEqual(['apps/web']);
			expect(directoryOf('scripts/build-emails.ts')).toEqual(['packages/emails']);
			expect(directoryOf('run knip --no-progress')).toEqual([
				'apps/web',
				'packages/backend',
				'packages/product-config'
			]);
			expect(directoryOf(`eslint --fix ${app} ${backend} ${backendScript}`)).toEqual(['']);
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 60_000);

	it('starts the Knip project of the one workspace a named file belongs to', () => {
		const checkout = createCheckerClone('present', WORKSPACE_CREATOR);
		const probe = 'packages/tooling/src/probe.ts';
		writeProbe(checkout, probe, 'export const toolingProbe = 1;\n');
		mkdirSync(path.join(checkout.repository, 'apps', 'web'), { recursive: true });
		try {
			const result = spawnSync(
				BUN,
				[
					path.join(checkout.repository, 'scripts/__fixtures__/static-checks/layout-driver.ts'),
					probe
				],
				{ cwd: checkout.repository, env: checkout.env, encoding: 'utf8' }
			);
			const output = `${result.stdout}${result.stderr}`;
			const runs = readCommandRuns(checkout.env.STATIC_CHECKS_COMMAND_LOG!, checkout.repository);

			expect(result.status, output).toBe(0);
			expect(runs.filter((run) => run.args.includes('knip'))).toEqual([
				{ command: 'bun', args: ['run', 'knip', '--no-progress'], cwd: 'packages/tooling' }
			]);
			expect(output).toMatch(/^ {2}tooling knip {5}whole project$/m);
			expect(output).toMatch(/^ {2}web knip {9}skipped . no named file of its owners$/m);
		} finally {
			rmSync(checkout.directory, { recursive: true, force: true });
		}
	}, 60_000);
});
