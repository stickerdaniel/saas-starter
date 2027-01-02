import type { Owner } from '../../.agents/skills/upstream-sync/layout/v3';
import { startProseWorkers } from '../english-policy/workers';
import { checkBannedPatterns } from './banned-patterns';
import { assertInstalled } from './installed';
import type { LintProject } from './layout';
import { checkFormatting } from './prettier';
import { checkEnglishProse, checkLiteralControlCharacters, englishProseFiles } from './prose';
import { argumentBatches, runCommand, startCommand, type CommandLine } from './process';
import { isBrief, note } from './report';
import { commandLine, runStep, type CheckRun } from './run';
import { checkSpelling } from './spelling';

type LintProjectState = 'no named file' | 'no creator package' | 'starts';

/** The ESLint config and the sources of its local rules: a change to one can report any file. */
const ESLINT_RULE_SOURCE = /^(?:eslint\.config|eslint\/.+|packages\/eslint-plugin\/src\/.+)\.js$/;

/** Each whole-project linter of the layout, and whether this run starts it. */
function lintProjectsOf<O extends Owner>(run: CheckRun<O>) {
	const { layout, mode, ledgerInputs } = run;
	const startedByNamedFile = ({ startedBy, startedUnder = '' }: LintProject<Owner>) =>
		ledgerInputs.some(
			(file) => file.startsWith(startedUnder) && startedBy.includes(layout.ownerOf(file))
		);
	return Object.entries(layout.lintProjects).map(([name, project]) => {
		const state: LintProjectState =
			mode !== 'full' && !startedByNamedFile(project)
				? 'no named file'
				: project.needsCreatorPackage && run.creatorState === 'absent'
					? 'no creator package'
					: 'starts';
		return { name, project, line: commandLine(layout, project), state } as const;
	});
}

/**
 * A full CI run only asserts, so no check in it writes a file another one reads. The
 * project-wide linters and the English prose workers start before their steps and run beside
 * the checks before them; each still reports, and earns ledger credit, at its own step. Other
 * runs stay sequential: a fix run rewrites files that knip and oxlint read. A crash kills the
 * started process groups, which Windows lacks, and a cancelled run leaves them to the
 * disposable GitHub Actions job, so a local `--ci` run stays sequential too.
 */
function startsEarly<O extends Owner>(run: CheckRun<O>): boolean {
	return (
		run.ciMode &&
		run.mode === 'full' &&
		process.platform !== 'win32' &&
		process.env.GITHUB_ACTIONS === 'true'
	);
}

function startEarly<O extends Owner>(
	run: CheckRun<O>,
	projectEslint: CommandLine,
	oxlint: CommandLine
) {
	if (!startsEarly(run)) return undefined;
	return {
		eslint: startCommand(...projectEslint),
		oxlint: startCommand(...oxlint),
		prose: startProseWorkers(
			englishProseFiles(run.fullExistingPaths, run.routed.proseKind),
			2,
			run.atRoot.cwd
		)
	};
}

/**
 * An error anywhere in the project fails the run. Warnings print for the files of the run only:
 * the other files keep theirs for a full run.
 */
async function runBriefOxlint(files: string[], atRoot: { readonly cwd: string }): Promise<void> {
	const oxlint = ['oxlint', '--format', 'unix'];
	await runCommand('bun', [...oxlint, '--quiet'], atRoot);
	const ofFiles = [...oxlint, '--no-error-on-unmatched-pattern', '--'];
	for (const batch of argumentBatches(files, ofFiles)) {
		await runCommand('bun', [...ofFiles, ...batch], atRoot);
	}
}

/**
 * Lint group: misspell, banned patterns, prettier, eslint, oxlint, workspace graph, actionlint.
 * `afterFixes` runs once Prettier and ESLint have written their fixes.
 */
export async function runLintChecks<O extends Owner>(
	run: CheckRun<O>,
	afterFixes: () => Promise<void>
): Promise<void> {
	const { ledger, atRoot, scopedMode } = run;
	// CI points this at a Bun build whose `bun lint` runs this ESLint config with the
	// Svelte rules in native code: https://github.com/stickerdaniel/bun/releases
	const bunLint = process.env.BUN_LINT_BINARY;
	const eslintFixArgs = run.assertMode ? [] : ['--fix'];
	const projectEslintWith = (fixArgs: string[]): CommandLine =>
		bunLint
			? [bunLint, ['lint', '--no-script', '--flavor=eslint', ...fixArgs, '.'], atRoot]
			: ['bun', ['eslint', '.', '--concurrency', '2', ...fixArgs], atRoot];
	const projectEslint = projectEslintWith(eslintFixArgs);
	/** Fixes stay in the named files. The staged gate reads only them, to stay fast. */
	const lintNamedFiles = async (files: string[]) => {
		await runCommand('bun', ['eslint', ...eslintFixArgs, ...files], atRoot);
		if (run.mode === 'files' && files.some((file) => ESLINT_RULE_SOURCE.test(file))) {
			await runCommand(...projectEslintWith([]));
		}
	};
	const oxlint: CommandLine = ['bun', ['oxlint'], atRoot];
	const early = startEarly(run, projectEslint, oxlint);

	await runStep(run, 'Spell checking', () => checkSpelling(run));
	await runStep(run, 'Banned patterns', () => checkBannedPatterns(run));
	await runStep(run, 'Literal control characters', () => checkLiteralControlCharacters(run));
	await runStep(run, 'English prose', () => checkEnglishProse(run, early?.prose));
	await runStep(run, 'Code formatting', () => checkFormatting(run));

	await runStep(run, 'ESLint', async () => {
		const files = ledger.filesFor('eslint');
		if (!scopedMode) {
			await (early?.eslint.finish() ?? runCommand(...projectEslint));
			ledger.ran('eslint');
		} else if (files.length > 0) {
			await lintNamedFiles(files);
			ledger.ran('eslint', files.length);
		} else {
			note('No JS/TS/Svelte files to lint');
			ledger.ran('eslint', 0);
		}
	});

	await afterFixes();

	await runStep(run, 'oxlint', async () => {
		if (isBrief()) await runBriefOxlint(ledger.filesFor('eslint'), atRoot);
		else await (early?.oxlint.finish() ?? runCommand(...oxlint));
		ledger.ran('oxlint');
	});

	await runStep(run, 'Workspace graph', async () => {
		await runCommand(
			'bun',
			['scripts/check-workspace-graph.ts', ...(isBrief() ? ['--quiet'] : [])],
			atRoot
		);
		ledger.ran('workspace graph');
	});

	await runStep(run, 'Workflows', async () => {
		if (scopedMode && ledger.filesFor('actionlint').length === 0) {
			note('No workflow files to lint');
			ledger.ran('actionlint', 0);
			return;
		}
		await runCommand('bun', ['run', 'lint:workflows'], atRoot);
		ledger.ran('actionlint');
	});
}

/** Refuses the run before its first command when a project knip will read lacks its packages. */
export function assertKnipProjectsInstalled<O extends Owner>(run: CheckRun<O>): void {
	if (run.mode === 'staged') return;
	for (const { project, state } of lintProjectsOf(run)) {
		if (state !== 'starts') continue;
		assertInstalled(project.startedUnder ?? run.layout.owners[project.runsIn].directory);
	}
}

/** Knip group: each whole-project knip run of the layout. */
export async function runKnipChecks<O extends Owner>(run: CheckRun<O>): Promise<void> {
	const { ledger } = run;
	const lintProjects = lintProjectsOf(run);
	// knip: unused files, exports and dependencies. Whole-project like oxlint and, like
	// oxlint, never counted by the ledger toward work on the caller's files. It needs the
	// generated email module from `bun install`'s postinstall, which CI runs first.
	// The staged pre-commit gate skips it: knip reads the working tree, so an untracked
	// scratch file would block an unrelated commit, and the hook stays a fast staged
	// lint. The pre-push file run and CI's knip scope still fail on new dead code.
	if (run.mode === 'staged') return;
	const early = startsEarly(run)
		? new Map(
				lintProjects.flatMap(({ name, line, state }) =>
					state === 'starts' ? [[name, startCommand(...line)] as const] : []
				)
			)
		: undefined;
	for (const { name, project, line, state } of lintProjects) {
		await runStep(run, project.title, async () => {
			if (state === 'no named file') {
				note(`No named file of ${project.startedBy.join(', ')}`);
				ledger.skipped(name, 'no named file of its owners');
			} else if (state === 'no creator package') {
				note('Generated project has no creator package');
				ledger.skipped(name, 'creator package removed by setup');
			} else {
				await (early?.get(name)?.finish() ?? runCommand(...line));
				ledger.ran(name);
			}
		});
	}
}
