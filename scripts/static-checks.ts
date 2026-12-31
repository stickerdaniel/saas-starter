/**
 * Static checks, cross-platform.
 *
 * Usage:
 *   bun scripts/static-checks.ts                      - Check all files, auto-fix (local dev)
 *   bun scripts/static-checks.ts --ci                  - Check all files, assert-only (CI)
 *   bun scripts/static-checks.ts --ci --scope lint     - Linting checks only (CI job group)
 *   bun scripts/static-checks.ts --ci --scope knip     - knip only (CI job group)
 *   bun scripts/static-checks.ts --ci --scope types    - Type checking only (CI job group)
 *   bun scripts/static-checks.ts --scope compat        - Convex consumer compatibility only
 *   bun scripts/static-checks.ts --scope format files  - Assert formatting only
 *   bun scripts/static-checks.ts --staged              - Check only staged files (pre-commit)
 *   bun scripts/static-checks.ts file1.ts file2.svelte - Check specific files
 *   ... | bun scripts/static-checks.ts --files-from -  - Check a NUL-separated computed list
 *                                                        (see --files-from on the producer's
 *                                                        exit status, which a pipe discards)
 *
 * Flags:
 *   --ci         Assert mode: uses --check for formatting, omits --fix for ESLint.
 *                Requires misspell to be installed (fails if missing).
 *   --staged     Assert-only staged-file gate; skips knip. Run fix mode before staging and retrying.
 *                Prints a step only when its tools report something. Oxlint warnings cover the
 *                staged files, its errors the whole project.
 *   --scope      Run a subset of checks: "lint" (misspell, literal controls, English prose,
 *                banned patterns, prettier, eslint, oxlint, workspace graph, actionlint),
 *                "knip" (each project's knip), "types" (build-emails, svelte-check, CLI typecheck),
 *                assert-only "format" (prettier), or full-project-only "compat" (Convex
 *                consumer compatibility). Lint, knip and types run svelte-kit sync first.
 *                Omit to run lint, knip and types. A file-scoped or staged types run rejects a
 *                named source file that no type-checked TypeScript project reads.
 *   --files-from Read NUL-separated UTF-8 paths from a file, or from stdin with "-".
 *                This matches `git diff --no-relative --name-only --diff-filter=d -z`
 *                without quoting, deleted paths, or delimiter ambiguity. Records are
 *                repository-relative, and --no-relative keeps them so: with
 *                diff.relative set, git strips the prefix of the current subdirectory
 *                and drops everything above it, so a record would name a same-named
 *                file at the root. An empty stream is a legal no-op, so the producer's
 *                exit status is the caller's job: a shell without `pipefail` reports
 *                only the last command, so `git diff` exiting 128 on a bad revision
 *                emits nothing, this checker exits 0 over an empty list, and the
 *                pipeline reads as a pass. Write the list to a file and check git's
 *                status before invoking, or set `pipefail`.
 *                Measured: pipeline_status=0 git_status=128 checker_status=0.
 *
 * A failed step does not end the run: every later step still reports, the last lines name
 * the failed ones, and the exit status is that of the first. Only bad input, a failed
 * svelte-kit sync, which the later steps read the output of, and a crash end it early.
 *
 * Paths are validated and normalized at intake (see resolveInputs). An empty
 * argument, a newline-joined blob, a missing path, or a path outside the repo is a
 * hard error, never a run that checks nothing and reports success.
 */

import path from 'path';
import type { Owner } from '../.agents/skills/upstream-sync/layout/v3';
import { refuseOlderBun } from './bun-pin';
import { sanitizeTerminalField } from './terminal-output';
import { parseCli, usesAssertOnlyChecks } from './static-checks/cli';
import { checkCompatibility } from './static-checks/compat';
import { creatorPackageState } from './static-checks/creator-package';
import { namedInputs } from './static-checks/inputs';
import { checkKnowledgePlacement } from './static-checks/knowledge';
import { CHECKOUT_LAYOUT, type CheckLayout } from './static-checks/layout';
import { finish, Ledger } from './static-checks/ledger';
import { assertKnipProjectsInstalled, runKnipChecks, runLintChecks } from './static-checks/lint';
import {
	assertSafePaths,
	existingRepositoryPaths,
	REPO_ROOT,
	repositoryPaths
} from './static-checks/paths';
import {
	checkFormatScope,
	prettierFormattableFiles,
	prettierProjectPaths,
	prettierTraversalPaths
} from './static-checks/prettier';
import { colors, note, reportBriefly, RULE } from './static-checks/report';
import { LINT_CHECKS, routesOf, TYPE_CHECKS } from './static-checks/routes';
import { runStep, type CheckRun } from './static-checks/run';
import { assertStagedChangeUnchanged, readStagedChange } from './static-checks/staged';
import { syncSvelteKit } from './static-checks/sync';
import { assertTypeProjectsInstalled, runTypeChecks } from './static-checks/type-checks';

export { middleDotOrEmDashLines } from './static-checks/banned-patterns';
export { usesAssertOnlyChecks } from './static-checks/cli';
export { compatibilityInvocation } from './static-checks/compat';
export { creatorPackageState } from './static-checks/creator-package';
export { FILES_FROM_GIT_PRODUCER, resolveInputs } from './static-checks/inputs';
export {
	checkoutLocaleCatalog,
	locateOwner,
	resolveCommand,
	type CheckLayout,
	type ExceptRule,
	type LayoutCommand,
	type LayoutTask,
	type LintProject,
	type OwnerChecks,
	type PathRule,
	type ResolvedCommand,
	type Route,
	type RoutedCheck,
	type TypeCheck,
	type TypeProject
} from './static-checks/layout';
export {
	assertSafePaths,
	existingRepositoryPaths,
	formatPathForDiagnostic,
	isIgnoredPath,
	isNeverWalked,
	repositoryPaths,
	unsafePathCodepoints
} from './static-checks/paths';
export {
	prettierArguments,
	prettierFormattableFiles,
	prettierLiteralPattern,
	prettierProjectPaths,
	prettierTraversalPaths
} from './static-checks/prettier';
export { argumentBatches, runCommand, startCommand } from './static-checks/process';
export {
	authoredTextFiles,
	englishProseFiles,
	englishProseFindings,
	literalControlCharacterViolations
} from './static-checks/prose';
export { ROUTES, routesOf } from './static-checks/routes';
export { spellcheckFiles } from './static-checks/spelling';
export { SVELTE_KIT_SYNC_WAIT_MESSAGE } from './static-checks/sync';
export {
	filesOutsideTypeProjects,
	typeProjectConfigs,
	typeRuns
} from './static-checks/type-checks';

/** Runs the checks over the tree `layout` describes. */
export async function runStaticChecks<O extends Owner>(layout: CheckLayout<O>): Promise<void> {
	const cli = parseCli();
	const { ciMode, scope, mode } = cli;
	const shouldRunLint = !scope || scope === 'lint';
	const shouldRunKnip = !scope || scope === 'knip';
	const shouldRunTypes = !scope || scope === 'types';
	if (mode === 'staged') reportBriefly();
	const scopedMode = mode === 'files' || mode === 'staged';
	const scopeLabel = scope ?? 'lint + knip + types';

	const named = mode === 'files' ? namedInputs(cli) : undefined;
	const creatorState =
		scope === 'format' || scope === 'compat' ? undefined : creatorPackageState(layout);
	const staged = mode === 'staged' ? readStagedChange() : undefined;
	const inputs = named ?? staged?.inputs ?? [];

	const fullRepositoryPaths = mode === 'full' ? repositoryPaths() : [];
	const fullExistingPaths = existingRepositoryPaths(fullRepositoryPaths);
	const countFullFormatter = mode === 'full' && (scope === 'format' || shouldRunLint);
	const fullFormatPaths = countFullFormatter ? prettierTraversalPaths(REPO_ROOT, true) : [];
	if (scope !== 'format') assertSafePaths(mode === 'full' ? fullRepositoryPaths : inputs);

	// Every file-scoped run needs the formatter route for the zero-work invariant. Every full
	// run that includes lint counts the same filesystem traversal Prettier performs. Without
	// this on `--scope lint`, that required workflow would report "whole project" and exit 0
	// when `.prettierignore` matched every file.
	const ledgerInputs = countFullFormatter ? fullFormatPaths : inputs;
	const prettierInputs = prettierProjectPaths(ledgerInputs, REPO_ROOT, scopedMode);
	const formattable = await prettierFormattableFiles(prettierInputs);
	assertSafePaths(formattable);
	const routed = routesOf(layout);
	const ledger = new Ledger(mode, routed.routes, ledgerInputs, formattable, staged?.removedPaths);
	if (staged?.deletionOnly) {
		ledger.noWork('staged changes only delete paths absent from the final index');
	}

	note(RULE);
	note(
		mode === 'full'
			? `Static Checks (full project — ${scopeLabel})`
			: `Static Checks (${ledger.named} ${mode === 'staged' ? 'staged' : 'specified'} files — ${scopeLabel})`
	);
	note(`${RULE}\n`);

	const run: CheckRun<O> = {
		layout,
		routed,
		ledger,
		mode,
		scope,
		scopeLabel,
		ciMode,
		scopedMode,
		assertMode: usesAssertOnlyChecks(ciMode, mode),
		atRoot: { cwd: path.join(REPO_ROOT, layout.owners.root.directory) },
		creatorState,
		ledgerInputs,
		fullExistingPaths,
		formattable,
		step: 1
	};

	if (scope === 'compat' || scope === 'format') {
		await (scope === 'compat'
			? runStep(run, 'Convex consumer compatibility', () => checkCompatibility(run))
			: runStep(run, 'Code formatting', () => checkFormatScope(run)));
		finish(ledger, scopeLabel);
		return;
	}

	if (!shouldRunLint) {
		for (const id of LINT_CHECKS) {
			ledger.skipped(id, `--scope ${scope}`, scopedMode && ledger.filesFor(id).length > 0);
		}
	}
	if (!shouldRunTypes) {
		for (const id of TYPE_CHECKS) {
			ledger.skipped(id, `--scope ${scope}`, scopedMode && ledger.filesFor(id).length > 0);
		}
	}

	if (shouldRunTypes) assertTypeProjectsInstalled(run);
	if (shouldRunKnip) assertKnipProjectsInstalled(run);
	await syncSvelteKit(run);
	const checkTypes = async () => {
		if (shouldRunTypes) await runTypeChecks(run);
	};
	await (shouldRunLint ? runLintChecks(run, checkTypes) : checkTypes());
	if (shouldRunKnip) await runKnipChecks(run);
	if (shouldRunLint) await runStep(run, 'Knowledge placement', () => checkKnowledgePlacement(run));
	if (staged) await runStep(run, 'Staged bytes', () => assertStagedChangeUnchanged(staged));

	finish(ledger, scopeLabel);
}

// Guarded so static-checks.test.ts can import resolveInputs and ROUTES without
// running the gate or changing the importing process's exit code.
if (import.meta.main) {
	refuseOlderBun(
		REPO_ROOT,
		'Upgrade Bun the way you installed it, check "bun --version", then run "bun install --frozen-lockfile" and this command again.'
	);
	// Default-deny: finish() is the only path that writes a zero exit code.
	process.exitCode = 2;
	runStaticChecks(CHECKOUT_LAYOUT).catch((error: Error) => {
		console.error(
			`${colors.red}Fatal error: ${sanitizeTerminalField(error.message)}${colors.reset}`
		);
		process.exit(1);
	});
}
