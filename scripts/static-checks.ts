/**
 * Static checks, cross-platform.
 *
 * Usage:
 *   bun scripts/static-checks.ts                      - Check all files, auto-fix (local dev)
 *   bun scripts/static-checks.ts --ci                  - Check all files, assert-only (CI)
 *   bun scripts/static-checks.ts --ci --scope lint     - Linting checks only (CI job group)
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
 *   --scope      Run a subset of checks: "lint" (misspell, literal controls, English prose,
 *                banned patterns, prettier, eslint, oxlint, root and CLI knip), "types"
 *                (build-emails, svelte-check, CLI typecheck), assert-only "format"
 *                (prettier), or full-project-only "compat" (Convex consumer compatibility).
 *                Lint and types run svelte-kit sync first.
 *                Omit to run lint and types. A file-scoped or staged types run rejects a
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
 * Paths are validated and normalized at intake (see resolveInputs). An empty
 * argument, a newline-joined blob, a missing path, or a path outside the repo is a
 * hard error, never a run that checks nothing and reports success.
 */

import { spawnSync } from 'child_process';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'fs';
import { availableParallelism } from 'os';
import path from 'path';
import { getFileInfo } from 'prettier';
import type { Diagnostic } from 'typescript';
import { fileURLToPath } from 'url';
import { parseArgs } from 'util';
import {
	BASE_TABLE,
	WORKSPACES,
	type Owner,
	type StarterWorkspace
} from '../.agents/skills/upstream-sync/layout/v3';
import knowledgePolicy from '../knowledge-policy.config';
import { findLiteralControlCharacters } from '../packages/eslint-plugin/src/control-character-policy.js';
import { refuseOlderBun } from './bun-pin';
import {
	checkEnglishText,
	formatEnglishFinding,
	isJavaScriptSourceFile,
	localeCatalogOf,
	proseKindForFile,
	type EnglishFinding,
	type LocaleCatalog,
	type ProseKind
} from './english-policy/content';
import { startProseWorkers, type ProseFile } from './english-policy/workers';
import {
	activeGitIndexFingerprint,
	getStagedChanges,
	getStagedFiles,
	sanitizedGitEnv,
	stagedFilesMatchWorktree,
	stagedFilesWithContentAttributes,
	stagedGitEnv
} from './git-context';
import { formatPolicyFinding, matchesKnowledgeCandidate } from './knowledge-policy/policy';
import { runKnowledgePolicy } from './knowledge-policy/repository';
import type { WorkspaceRoot } from './path-sets';
import { MAINTAINER_CLI_SCRIPTS, referencesMaintainerCli } from './template-setup';
import {
	runSanitizedCommand,
	sanitizeTerminalField,
	sanitizeTerminalText,
	type SanitizedCommandOptions,
	type SanitizedCommandResult
} from './terminal-output';
import { withSvelteKitSyncLock } from './svelte-kit-sync-lock';

/** Printed while another process syncs this checkout; the guard test waits for it. */
export const SVELTE_KIT_SYNC_WAIT_MESSAGE =
	'Waiting for another SvelteKit sync of this checkout to finish...';

// Matches the CI static-checks.yml exclusions
const CONFIG = {
	ignorePaths: ['references/', 'scratch/'],
	misspell: {
		ignore: ['node_modules/', '.git/', '.svelte-kit/', 'references/']
	},
	bannedPatterns: {
		/** shadcn v1 and Tailwind v3 tokens and legacy class names */
		deprecated:
			/ring-offset-background|ring-offset-foreground|text-destructive-foreground|flex-shrink-0|bg-gradient-to-/,
		/** animate-spin without the motion-safe: prefix (WCAG 2.3.3); longer animate-spin-* names pass */
		bareAnimateSpin: /(?<!motion-safe:)animate-spin(?![\w-])/,
		/**
		 * Static value imports/re-exports of the Sentry SDK under src/. They defeat
		 * dead-code elimination when PUBLIC_SENTRY_DSN is unset and ship the SDK to
		 * first paint. Lazy-load via #lib/monitoring/sentry instead; `import type`
		 * stays allowed (erased at build time).
		 */
		staticSentryImport: /(?:import|export)\s+(?!type[\s{])[^'"]*from\s*['"]@sentry\/sveltekit['"]/,
		/**
		 * Shell-string spawning. Build argument arrays and use spawn-style helpers
		 * instead (see runCommand in scripts/process/command-runner.ts). Scope: this
		 * scanner covers the source each owner's banned-pattern route names (full runs
		 * glob that set; --staged and file-argument runs filter the given files down to it).
		 */
		execSync: /\bexecSync\s*\(/,
		/**
		 * Ungated Tolgee apiKey in the root layout. Passed straight to
		 * tolgeeBuilder.init, the key survives DCE, so Vite inlines it into the
		 * deployed client bundle and production and preview builds fetch translations
		 * from the Tolgee server at runtime. The gate is import.meta.env.DEV (see
		 * src/routes/+layout.svelte), which eliminates the key and its value from
		 * non-dev builds. The gated form reads `import.meta.env.DEV ?` right after the
		 * colon, so this pattern only matches the unguarded assignment.
		 */
		ungatedTolgeeApiKey: /apiKey:\s*import\.meta\.env\.VITE_TOLGEE_API_KEY/
	}
};

/**
 * A middle dot or em dash, written as the character or in a form JSON.parse or the
 * browser decodes into it: a JSON escape preceded by an even run of backslashes, an
 * HTML5 named reference with its exact spelling (only the legacy `&middot` may drop
 * its semicolon), or a numeric reference with or without its semicolon.
 */
const MIDDLE_DOT_OR_EM_DASH =
	/[\u00B7\u2014]|(?<!\\)(?:\\\\)*\\u(?:00[bB]7|2014)|&(?:middot;?|centerdot;|CenterDot;|mdash;)|&#0*(?:183|8212)(?![0-9])|&#[xX]0*(?:[bB]7|2014)(?![0-9a-fA-F])/u;

/** Markup that never renders as text: comments, and script and style elements. */
const UNRENDERED_MARKUP = /<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1\s*>/gi;

/**
 * The 1-based lines of a shipped text file that render a middle dot or em dash. The
 * template bans both from everything the app ships; ESLint's
 * local/no-middle-dot-or-em-dash covers code, and this covers the shipped text
 * each owner of the CheckLayout names. In HTML and SVG, comments, scripts and styles are blanked
 * first, line breaks kept, the way ESLint leaves comments and `<style>` alone.
 * Markdown keeps them, since a code span that shows `<script>` renders its text.
 */
export function middleDotOrEmDashLines(file: string, text: string): number[] {
	const rendered = /\.(?:html|svg)$/.test(file)
		? text.replace(UNRENDERED_MARKUP, (region) => region.replace(/[^\n]/g, ' '))
		: text;
	return rendered
		.split('\n')
		.flatMap((line, index) => (MIDDLE_DOT_OR_EM_DASH.test(line) ? [index + 1] : []));
}

// ANSI colors for direct terminal runs. Wrappers set NO_COLOR before sanitizing output.
const colors =
	process.env.NO_COLOR === undefined
		? {
				reset: '\x1b[0m',
				bold: '\x1b[1m',
				green: '\x1b[32m',
				yellow: '\x1b[33m',
				red: '\x1b[31m'
			}
		: { reset: '', bold: '', green: '', yellow: '', red: '' };

// Intake: argv and file arguments become validated, repo-relative POSIX paths

/** Repo root, from this script's own location. Correct under worktrees and nesting. */
// fileURLToPath, not Bun's import.meta.dir: the latter is undefined under vitest,
// which imports this module for scripts/static-checks.test.ts.
const REPO_ROOT = realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));

const USAGE = '  Flags: --ci, --staged, --scope <lint|types|format|compat>, --files-from <path|->';

/**
 * Directories a directory expansion never descends into, split the way .gitignore splits
 * them: `/build`, `/dist` and `/.svelte-kit` are anchored there and a tracked
 * `src/build/generator.ts` is an ordinary source file, while `node_modules`, `.git` and
 * `.convex` are ignored at any depth. One flat segment list would drop the former, and a
 * substring comparison would read `src/redist/` as `dist/`.
 */
const NEVER_WALK_ANYWHERE = new Set(['node_modules', '.git', '.convex']);
const NEVER_WALK_AT_ROOT = new Set(['.svelte-kit', 'build', 'dist']);

export function isNeverWalked(file: string): boolean {
	const segments = file.split('/');
	return (
		segments.some((segment) => NEVER_WALK_ANYWHERE.has(segment)) ||
		NEVER_WALK_AT_ROOT.has(segments[0]!)
	);
}

/** Git arguments whose `-z` records `--files-from -` reads; the newline diagnostic names them. */
export const FILES_FROM_GIT_PRODUCER = [
	'diff',
	'--no-relative',
	'--name-only',
	'--diff-filter=d',
	'-z'
] as const;

/** A gate that cannot see its input must never report success. */
function fail(message: string, hint?: string): never {
	console.error(`${colors.red}${sanitizeTerminalField(message)}${colors.reset}`);
	if (hint) console.error(sanitizeTerminalText(hint));
	process.exit(1);
}

const PATH_BIDI = new Set([
	0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069
]);

function unsafePathCodepoint(code: number): boolean {
	return (
		code <= 0x1f ||
		code === 0x7f ||
		(code >= 0x80 && code <= 0x9f) ||
		code === 0x2028 ||
		code === 0x2029 ||
		code === 0xfeff ||
		code === 0xfffd ||
		PATH_BIDI.has(code)
	);
}

export function formatPathForDiagnostic(file: string): string {
	let escaped = '';
	for (let index = 0; index < file.length; index++) {
		const code = file.charCodeAt(index);
		escaped += unsafePathCodepoint(code)
			? `\\u${code.toString(16).padStart(4, '0').toUpperCase()}`
			: file[index];
	}
	return JSON.stringify(escaped);
}

export function unsafePathCodepoints(file: string): string[] {
	const found: string[] = [];
	for (let index = 0; index < file.length; index++) {
		const code = file.charCodeAt(index);
		if (unsafePathCodepoint(code)) {
			found.push(`U+${code.toString(16).padStart(4, '0').toUpperCase()}`);
		}
	}
	return found;
}

export function assertSafePaths(files: string[]): void {
	for (const file of files) {
		const [codepoint] = unsafePathCodepoints(file);
		if (codepoint) {
			fail(`Unsafe ${codepoint} in repository path ${formatPathForDiagnostic(file)}.`);
		}
	}
}

function decodeUtf8(bytes: Uint8Array, error: string): string {
	try {
		return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
	} catch {
		fail(error);
	}
}

export function repositoryPaths(): string[] {
	const result = spawnSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], {
		cwd: REPO_ROOT,
		env: sanitizedGitEnv()
	});
	if (result.status !== 0) fail('Failed to list repository paths.');
	return decodeUtf8(result.stdout, 'Repository contains a path whose bytes are not valid UTF-8.')
		.split('\0')
		.filter(Boolean);
}

export function existingRepositoryPaths(files: string[]): string[] {
	return files.filter((file) => existsSync(path.join(REPO_ROOT, file)));
}

/**
 * The formatter's own view of a path list: symlinks removed, missing paths either fatal or
 * dropped. Prettier exits 2 on an explicitly named symlink ("Explicitly specified pattern
 * ... is a symbolic link"), and this differs on purpose: a link carries a target path
 * instead of formattable source, so refusing one would fail a whole computed list over an
 * entry with nothing to format. A list that holds only links is a legal zero, the same as
 * a list of images.
 */
export function prettierProjectPaths(
	files: string[],
	cwd = REPO_ROOT,
	failOnMissing = false
): string[] {
	return files.filter((file) => {
		try {
			const entry = lstatSync(path.join(cwd, file));
			if (entry.isSymbolicLink()) return false;
			if (!entry.isFile()) {
				fail(`Named formatter path is not a regular file: ${formatPathForDiagnostic(file)}.`);
			}
			return true;
		} catch (error) {
			if (!isMissingPathError(error)) throw error;
			if (failOnMissing) {
				fail(`Named path disappeared before formatter routing: ${formatPathForDiagnostic(file)}.`);
			}
			return false;
		}
	});
}

/** A path that vanished between two syscalls, the only traversal race to absorb. */
function isMissingPathError(error: unknown): boolean {
	return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT';
}

/**
 * Whether a path the index removed is still in the worktree under that exact name. A lookup
 * alone is not enough: on a case-insensitive filesystem the old spelling of a case-only rename
 * resolves to the new file. The directory listing holds the stored name, which also keeps a
 * recreated hard link to a surviving file visible where an inode comparison would hide it.
 */
function removedPathOnDisk(file: string): boolean {
	const absolute = path.join(REPO_ROOT, file);
	try {
		lstatSync(absolute);
	} catch (error) {
		if (isMissingPathError(error)) return false;
		throw error;
	}
	return readdirSync(path.dirname(absolute)).includes(path.basename(absolute));
}

/**
 * Directory segments Prettier's CLI skips before glob expansion, whether or not an ignore
 * file names them. `getFileInfo()` applies node_modules and ignore files but not this VCS
 * list, so explicit paths need the same closed set here or the ledger counts work the CLI
 * silently discards. Pinned against Prettier 3.9.5's DirectoryIgnorer in the contract tests.
 */
const PRETTIER_ALWAYS_IGNORED_DIRECTORIES = new Set(['.git', '.sl', '.svn', '.hg', '.jj']);

function isPrettierAlwaysIgnoredPath(file: string): boolean {
	return file.split('/').some((segment) => PRETTIER_ALWAYS_IGNORED_DIRECTORIES.has(segment));
}

/** Files reachable by Prettier's directory traversal before file-level classification. */
export function prettierTraversalPaths(
	cwd = REPO_ROOT,
	skipSessionArtifacts = false,
	relativeTo = cwd
): string[] {
	const files: string[] = [];
	const skippedDirectories = new Set([...PRETTIER_ALWAYS_IGNORED_DIRECTORIES, 'node_modules']);
	const walk = (directory: string, prefix: string): void => {
		// The same race in the other direction: the directory itself can be gone by the time
		// the recursion reaches it, and only that case is a skip.
		let names;
		try {
			names = readdirSync(directory, { encoding: 'buffer' });
		} catch (error) {
			if (isMissingPathError(error)) return;
			throw error;
		}
		for (const rawName of names) {
			const name = decodeUtf8(
				rawName,
				'Repository contains a path whose bytes are not valid UTF-8.'
			);
			const absolute = path.join(directory, name);
			// Prettier reads this phase through its own `lstatSafe`, which swallows ENOENT and
			// nothing else, and a generated tree such as .svelte-kit can lose an entry to a
			// concurrent sync between the readdir above and the stat below. Skipping a vanished
			// entry matches the formatter. Swallowing EACCES or EIO would hide a directory this
			// ledger has to account for.
			let entry;
			try {
				entry = lstatSync(absolute);
			} catch (error) {
				if (isMissingPathError(error)) continue;
				throw error;
			}
			if (entry.isSymbolicLink()) continue;
			const relative = prefix ? `${prefix}/${name}` : name;
			if (entry.isDirectory()) {
				if (skippedDirectories.has(name) || (skipSessionArtifacts && relative === 'scratch')) {
					continue;
				}
				walk(absolute, relative);
				continue;
			}
			if (entry.isFile()) files.push(relative);
		}
	};
	walk(cwd, toPosix(path.relative(relativeTo, cwd)));
	return files.sort();
}

function toPosix(p: string): string {
	return p.split(path.sep).join('/');
}

/**
 * The single door every caller-supplied path comes through. A path that is not
 * validated or not normalized here ends in a run that checks nothing and prints
 * "All checks passed!".
 *
 *   1. Validation. `static-checks.ts ""` (an empty shell variable expanded into a
 *      quoted argument) would count as one "specified file", match no extension
 *      filter, skip every check, and exit 0 (#691). A directory, a missing path, and
 *      a newline-joined blob would do the same.
 *
 *   2. Normalization. The banned-pattern scan and the Convex gate are
 *      `startsWith('src/')` prefix tests, so an absolute path matches neither and
 *      those checks no-op, while prettier, eslint and svelte-check accept the same
 *      path and make the run look substantive. AGENTS.md tells every agent to pass
 *      absolute paths, so this is the common case.
 *
 * Normalizing here covers every prefix gate at once, including the ones a fork adds.
 */
export function resolveInputs(
	raw: string[],
	origin: string,
	baseDirectory = process.cwd(),
	directoryPaths: (directory: string) => string[] = repositoryPaths,
	// Only the formatter refuses to resolve a symlink, because Prettier itself does
	// (`followSymbolicLinks: false`, and an explicitly named link is an error): it has to see
	// the link's own path so its ignore rules and its diagnostics name what was typed. Every
	// other scope routes by extension and needs the target. Lint and types expand a directory
	// link, and .claude/skills is a tracked one whose target holds TypeScript, so refusing it
	// here would drop those files from a types run that still reports success. A leaf link is
	// the same question: `probe.md -> probe.ts` under the link's own name reaches no checker
	// and the run exits 0 having checked nothing.
	followSymbolicLinks = true
): string[] {
	const out = new Set<string>();

	for (const arg of raw) {
		if (arg === '') {
			fail(
				`Empty path in ${origin}.`,
				'  An empty string is not a file. This is usually a caller expanding an empty\n' +
					'  variable into a quoted argument (`static-checks.ts "$FILES"`). Pass no\n' +
					'  arguments to check the whole project, or use `--files-from -` for a list\n' +
					'  that may legitimately be empty.'
			);
		}
		if (/[\r\n]/.test(arg)) {
			fail(
				`Newline inside a single path argument (${origin}): ${JSON.stringify(arg.slice(0, 40))}`,
				"  A computed list arrived as one positional argument. Pipe Git's native\n" +
					`  path records instead: \`git ${FILES_FROM_GIT_PRODUCER.join(' ')} | ... --files-from -\`.`
			);
		}

		// Resolve against the invocation cwd (what the caller typed is relative to), then
		// re-express against the repo root (what every gate below assumes). realpath on both
		// sides keeps a checkout reached through a symlink (/tmp -> /private/tmp, a symlinked
		// worktree) from reading as "outside the repo".
		const invocationBase = path.resolve(baseDirectory);
		const absolute = path.resolve(invocationBase, arg);
		if (!existsSync(absolute)) fail(`No such file (${origin}): ${formatPathForDiagnostic(arg)}`);

		const real = realpathSync(absolute);
		const target = statSync(real);
		const isOutside = (native: string): boolean => {
			const relative = toPosix(native);
			return relative === '..' || relative.startsWith('../') || path.isAbsolute(native);
		};
		// The resolved target and the named path must both live in the repository. Checking
		// only the latter would let an in-repository symlink expose an external file.
		if (isOutside(path.relative(REPO_ROOT, real))) {
			fail(
				`Path is outside the repository (${origin}): ${formatPathForDiagnostic(arg)}`,
				`  Repo root: ${formatPathForDiagnostic(REPO_ROOT)}`
			);
		}
		const isSymlink = lstatSync(absolute).isSymbolicLink();
		// The formatter must classify the path the caller named, including every symlinked
		// ancestor, because ignore rules are path rules. Canonicalizing `alias/probe.ts` to an
		// ignored target under `scratch/` would turn a direct Prettier failure into a zero-file
		// pass. A relative argument can be re-rooted through a symlinked invocation cwd without
		// resolving any component it names. Absolute arguments keep their own spelling.
		const fromInvocation = path.relative(invocationBase, absolute);
		const insideInvocation =
			fromInvocation === '' ||
			(fromInvocation !== '..' &&
				!fromInvocation.startsWith(`..${path.sep}`) &&
				!path.isAbsolute(fromInvocation));
		const named =
			!path.isAbsolute(arg) || insideInvocation
				? path.resolve(realpathSync(invocationBase), fromInvocation)
				: absolute;
		// An absolute alias outside the physical repository is rejected even when its target
		// resolves inside. Preserving its spelling would require carrying absolute paths through
		// a repository-relative ledger, while canonicalizing it changes anchored ignore rules:
		// direct Prettier checks `alias/scratch/probe.ts`, the wrapper would reclassify it as root
		// `scratch/probe.ts`, and the ignored-path no-op would exit 0. Failing closed is the only
		// sound contract until the ledger can represent external aliases explicitly.
		const located = followSymbolicLinks ? real : named;
		const native = path.relative(REPO_ROOT, located);
		const relative = toPosix(native);
		if (isOutside(native)) {
			fail(
				`Path is outside the repository (${origin}): ${formatPathForDiagnostic(arg)}`,
				`  Repo root: ${formatPathForDiagnostic(REPO_ROOT)}`
			);
		}

		if (target.isDirectory() && (followSymbolicLinks || !isSymlink)) {
			let matched = false;
			// The resolved target, not the name that was typed. Git lists a directory symlink
			// as one entry and knows nothing below it, so a prefix built from the link matches
			// nothing and the expansion silently yields the link alone.
			//
			// A child of the expansion that is itself a link keeps the name Git listed, which is
			// this repository's own view of it and the path every route is written against. It
			// also means a directory link among those children is not descended into, so a
			// `--scope types` run over a directory of directory links reports success having
			// checked nothing; see #865, which is where that whole semantics belongs.
			const walked = toPosix(path.relative(REPO_ROOT, real));
			const prefix = walked === '' ? '' : `${walked}/`;
			const namedDirectory = toPosix(path.relative(REPO_ROOT, located));
			for (const file of directoryPaths(real)) {
				if ((prefix && !file.startsWith(prefix)) || !existsSync(path.join(REPO_ROOT, file)))
					continue;
				if (isNeverWalked(file)) continue;
				matched = true;
				// Prettier traverses the caller-visible directory. The traversal function walks the
				// resolved target so it can read the filesystem, then this maps each child back under
				// the alias the caller named. Without that mapping, `alias/subdir` targeting root
				// `scratch/` is classified under the target ignore rule and exits 0 on an unformatted
				// file that direct Prettier finds through the alias.
				if (!followSymbolicLinks) {
					const suffix = prefix === '' ? file : file.slice(prefix.length);
					out.add(namedDirectory === '' ? suffix : `${namedDirectory}/${suffix}`);
				} else {
					out.add(file);
				}
			}
			if (!matched)
				fail(`Directory contains no files to check (${origin}): ${formatPathForDiagnostic(arg)}`);
			continue;
		}

		out.add(relative);
	}

	return [...out].sort();
}

/** NUL-separated paths from a file, or from stdin with "-". An empty list is legal. */
function readFilesFrom(source: string): string[] {
	const bytes =
		source === '-'
			? readFileSync(0)
			: existsSync(path.resolve(source))
				? readFileSync(path.resolve(source))
				: fail(`--files-from: no such file: ${formatPathForDiagnostic(source)}`);
	// `ignoreBOM: true` keeps U+FEFF visible so the explicit ambiguity check below runs.
	const raw = decodeUtf8(bytes, '--files-from contains bytes that are not valid UTF-8.');

	if (raw.charCodeAt(0) === 0xfeff) {
		fail(
			'--files-from must be UTF-8 without a byte-order mark.',
			'  A leading U+FEFF is ambiguous with a repository filename. Write BOM-less UTF-8.'
		);
	}

	if (raw === '') return [];
	const records = raw.split('\0');
	if (records.at(-1) === '') records.pop();
	if (records.some((record) => record === '')) {
		fail('--files-from contains an empty path record.');
	}
	return records;
}

// Ledger: one routing table, one accounting of what actually ran

export function isIgnoredPath(file: string): boolean {
	return CONFIG.ignorePaths.some((prefix) => file.startsWith(prefix));
}

/**
 * The paths below `under` whose remainder `name` matches, or every path below it without a
 * `name`, or the single path `file`. Both are relative to the owner's directory.
 */
export type PathRule =
	{ readonly under: WorkspaceRoot; readonly name?: RegExp } | { readonly file: string };

/** A PathRule, or every path of the owner that contains `containing` at any depth. */
export type ExceptRule = PathRule | { readonly containing: string };

/** The paths of one owner that a check reads: those `paths` names and `except` does not. */
export interface Route {
	readonly paths: readonly PathRule[];
	readonly except?: readonly ExceptRule[];
}

/** The checks whose files the CheckLayout names per owner. */
export type RoutedCheck =
	'misspell' | 'eslint' | 'svelte-check' | 'cli-types' | 'skill-types' | 'script-types' | 'convex';

export type TypeCheck = 'svelte-check' | 'cli-types' | 'skill-types' | 'script-types' | 'convex';

export interface OwnerChecks {
	/** The directory the owner's paths are relative to: its workspace root, or `''` for the repository root. */
	readonly directory: WorkspaceRoot;
	readonly routes: { readonly [C in RoutedCheck]?: Route };
	/**
	 * The directories of the owner's source code, relative to `directory`. The banned-pattern
	 * scan reads the `.svelte` and `.ts` files below them for code patterns, and the files that
	 * `sourceShippedText` of the layout names below them as shipped text.
	 */
	readonly sources?: readonly WorkspaceRoot[];
	/**
	 * Shipped text that ESLint does not parse: the locale values every surface renders, the
	 * legal pages and llms.txt that routes import raw, the support agent's seed prompt, the
	 * HTML shell, and the text files served as-is from static/.
	 * The banned-pattern scan reads these for a middle dot or em dash only; its code patterns
	 * have no meaning in JSON, SVG or prose.
	 */
	readonly shippedText?: readonly PathRule[];
	/** The directory whose `<language code>.json` files are the product's locale catalogs. */
	readonly localeCatalogs?: WorkspaceRoot;
}

interface CreatorChecks extends OwnerChecks {
	readonly rootScripts: typeof MAINTAINER_CLI_SCRIPTS | readonly [];
	readonly ownScripts: readonly string[];
}

/** Bun arguments, run in the directory of the owner `runsIn`. */
export interface LayoutCommand<O extends Owner> {
	readonly runsIn: StarterWorkspace | O;
	readonly args: readonly string[];
}

/**
 * A whole-project linter, named in the ledger by its key. A run over named files starts it
 * when a named file belongs to an owner in `startedBy`; a full run starts every project.
 */
export interface LintProject<O extends Owner> extends LayoutCommand<O> {
	readonly title: string;
	readonly startedBy: ReadonlyArray<StarterWorkspace | O>;
	/** Skipped when setup has removed the creator package. */
	readonly needsCreatorPackage?: true;
}

export interface TypeProject<O extends Owner> extends LayoutCommand<O> {
	readonly config: string;
}

export type LayoutTask = 'svelte-kit sync' | 'build-emails' | 'Autumn config' | 'convex compat';

/**
 * Where each check of this checker finds its files and runs, for one layout of the tree. A
 * product adds its own roots as owners `O` and keeps every starter owner.
 */
export interface CheckLayout<O extends Owner = StarterWorkspace> {
	/** The owner of a repository path. */
	readonly ownerOf: (path: string) => StarterWorkspace | O;
	readonly owners: { readonly [K in StarterWorkspace | O]: OwnerChecks } & {
		readonly 'create-saas-starter': CreatorChecks;
	};
	/**
	 * Shipped text below every source directory of every owner, by its path below that
	 * directory: the SVGs components import.
	 */
	readonly sourceShippedText: RegExp;
	/** The project each type check reads, relative to the directory of `runsIn`, and its command. */
	readonly typeProjects: {
		readonly [T in TypeCheck]: { readonly [K in StarterWorkspace | O]?: TypeProject<O> };
	};
	readonly lintProjects: { readonly [name: string]: LintProject<O> };
	/** `convex compat` runs its arguments with the running Bun executable. */
	readonly tasks: { readonly [T in LayoutTask]: LayoutCommand<O> };
}

const EVERY_PATH: Route = { paths: [{ under: '' }] };
const FLAT_SOURCES: readonly WorkspaceRoot[] = ['src/'];
const BANNED_PATTERN_SOURCE = /\.(?:svelte|ts)$/;
const SCRIPT_SOURCE: PathRule = { under: 'scripts/', name: /\.ts$/ };
const ENGLISH_POLICY_BUNDLE: PathRule = { file: 'scripts/english-policy/pr-metadata.bundle.mjs' };
const FLAT_CREATOR_DIRECTORY = 'packages/create-saas-starter/';
const FLAT_LOCALE_CATALOGS = 'src/i18n/';
const GENERATED_CONVEX: ExceptRule = { containing: 'convex/_generated/' };
const EVERY_STARTER_OWNER = Object.keys(WORKSPACES) as StarterWorkspace[];

function everyStarterOwner(project: TypeProject<StarterWorkspace>) {
	return Object.fromEntries(EVERY_STARTER_OWNER.map((owner) => [owner, project]));
}

/** The tree as it is today: every path keeps the location the move table maps from. */
export const FLAT_CHECK_LAYOUT: CheckLayout = {
	ownerOf: (path) => BASE_TABLE.place(path)?.owner ?? 'root',
	sourceShippedText: /^.+\.svg$/,
	owners: {
		web: {
			directory: '',
			sources: FLAT_SOURCES,
			routes: {
				misspell: EVERY_PATH,
				eslint: EVERY_PATH,
				'svelte-check': EVERY_PATH,
				'script-types': { paths: [{ file: 'scripts/tsconfig.json' }, SCRIPT_SOURCE] }
			},
			shippedText: [
				{ under: 'src/lib/content/', name: /^.+\.(?:md|txt)$/ },
				{ file: 'src/app.html' },
				{ under: 'static/', name: /^.+\.(?:txt|md|json|svg|webmanifest)$/ }
			]
		},
		backend: {
			directory: '',
			sources: FLAT_SOURCES,
			routes: {
				misspell: { ...EVERY_PATH, except: [GENERATED_CONVEX] },
				eslint: EVERY_PATH,
				'svelte-check': EVERY_PATH,
				'script-types': { paths: [SCRIPT_SOURCE] },
				convex: {
					paths: [
						{ under: 'src/lib/convex/' },
						{ under: 'src/lib/confect/' },
						{ under: 'src/lib/convex-components/' }
					]
				}
			},
			shippedText: [{ file: 'src/lib/confect/support/instructions.txt' }]
		},
		ui: {
			directory: '',
			sources: FLAT_SOURCES,
			routes: {
				misspell: EVERY_PATH,
				eslint: EVERY_PATH,
				'svelte-check': EVERY_PATH
			}
		},
		emails: {
			directory: '',
			sources: FLAT_SOURCES,
			routes: {
				misspell: EVERY_PATH,
				eslint: EVERY_PATH,
				'svelte-check': EVERY_PATH,
				'script-types': { paths: [SCRIPT_SOURCE] }
			}
		},
		'product-config': {
			directory: '',
			sources: FLAT_SOURCES,
			routes: {
				misspell: { ...EVERY_PATH, except: [{ under: FLAT_LOCALE_CATALOGS }] },
				eslint: EVERY_PATH,
				'svelte-check': EVERY_PATH
			},
			shippedText: [{ under: FLAT_LOCALE_CATALOGS, name: /^[^/]+\.json$/ }],
			localeCatalogs: FLAT_LOCALE_CATALOGS
		},
		tooling: {
			directory: '',
			sources: ['src/test/'],
			routes: {
				misspell: EVERY_PATH,
				eslint: EVERY_PATH,
				'svelte-check': EVERY_PATH,
				'cli-types': { paths: [{ file: 'scripts/windows-job.ts' }] },
				'script-types': { paths: [SCRIPT_SOURCE] }
			}
		},
		'eslint-plugin': {
			directory: 'packages/eslint-plugin/',
			routes: { misspell: EVERY_PATH, eslint: EVERY_PATH, 'svelte-check': EVERY_PATH }
		},
		'create-saas-starter': {
			directory: FLAT_CREATOR_DIRECTORY,
			rootScripts: MAINTAINER_CLI_SCRIPTS,
			ownScripts: [],
			routes: {
				misspell: EVERY_PATH,
				eslint: EVERY_PATH,
				'cli-types': {
					paths: [{ under: '', name: /(?:^|\/)(?:package\.json|bun\.lock|tsconfig\.json)$|\.ts$/ }]
				}
			}
		},
		root: {
			directory: '',
			routes: {
				misspell: { ...EVERY_PATH, except: [ENGLISH_POLICY_BUNDLE] },
				eslint: { ...EVERY_PATH, except: [ENGLISH_POLICY_BUNDLE] },
				'svelte-check': EVERY_PATH,
				'skill-types': {
					paths: [
						{ file: '.agents/skills/tsconfig.json' },
						{ under: '.agents/skills/', name: /^[^/]+\/scripts\/.+\.ts$/ }
					]
				},
				'script-types': { paths: [SCRIPT_SOURCE] }
			}
		}
	},
	typeProjects: {
		'svelte-check': everyStarterOwner({
			runsIn: 'web',
			config: 'tsconfig.json',
			args: ['svelte-check', '--tsconfig', './tsconfig.json', '--tsgo-experimental-api']
		}),
		'cli-types': everyStarterOwner({
			runsIn: 'root',
			config: `${FLAT_CREATOR_DIRECTORY}tsconfig.json`,
			args: ['run', 'check:cli']
		}),
		'skill-types': everyStarterOwner({
			runsIn: 'root',
			config: '.agents/skills/tsconfig.json',
			args: ['run', 'check:skills']
		}),
		'script-types': everyStarterOwner({
			runsIn: 'root',
			config: 'scripts/tsconfig.json',
			args: ['run', 'check:scripts']
		}),
		convex: everyStarterOwner({
			runsIn: 'backend',
			config: 'src/lib/convex/tsconfig.json',
			args: ['run', 'check:convex']
		})
	},
	lintProjects: {
		knip: {
			title: 'knip',
			runsIn: 'web',
			startedBy: EVERY_STARTER_OWNER,
			args: ['knip', '--no-progress']
		},
		'cli knip': {
			title: 'create-saas-starter knip',
			runsIn: 'root',
			startedBy: EVERY_STARTER_OWNER,
			needsCreatorPackage: true,
			args: ['run', '--cwd', FLAT_CREATOR_DIRECTORY.slice(0, -1), 'knip', '--no-progress']
		}
	},
	tasks: {
		'svelte-kit sync': { runsIn: 'web', args: ['svelte-kit', 'sync'] },
		'build-emails': { runsIn: 'emails', args: ['scripts/build-emails.ts'] },
		'Autumn config': { runsIn: 'web', args: ['scripts/check-autumn-config.ts'] },
		'convex compat': { runsIn: 'root', args: ['scripts/convex-consumer-compat.ts'] }
	}
};

/** The layout of this checkout: the value the checker runs on. */
const CHECKOUT_LAYOUT: CheckLayout = FLAT_CHECK_LAYOUT;

/** The locale catalog `file` is in the layout of this checkout, for `check-english.ts`. */
export function checkoutLocaleCatalog(file: string): LocaleCatalog | undefined {
	return localeCatalogFor(CHECKOUT_LAYOUT, file);
}

function matchesRule(rules: readonly ExceptRule[], relative: string): boolean {
	return rules.some((rule) =>
		'file' in rule
			? relative === rule.file
			: 'containing' in rule
				? relative.includes(rule.containing)
				: relative.startsWith(rule.under) &&
					(rule.name === undefined || rule.name.test(relative.slice(rule.under.length)))
	);
}

/** The owner's checks and the path relative to its directory, the form every route reads. */
export function locateOwner<O extends Owner>(
	layout: CheckLayout<O>,
	file: string
): [owner: StarterWorkspace | O, checks: OwnerChecks, relative: string] {
	const owner = layout.ownerOf(file);
	const checks = layout.owners[owner];
	if (!file.startsWith(checks.directory)) {
		throw new Error(
			`${file} belongs to ${owner}, whose directory ${checks.directory} does not hold it`
		);
	}
	return [owner, checks, file.slice(checks.directory.length)];
}

/** A command of a layout with the absolute directory it runs in. */
export interface ResolvedCommand {
	readonly cwd: string;
	readonly args: readonly string[];
}

export function resolveCommand<O extends Owner>(
	layout: CheckLayout<O>,
	command: LayoutCommand<O>
): ResolvedCommand {
	return { cwd: path.join(REPO_ROOT, layout.owners[command.runsIn].directory), args: command.args };
}

export function typeRuns<O extends Owner>(
	layout: CheckLayout<O>,
	check: TypeCheck,
	files?: readonly string[]
): Array<TypeProject<O>> {
	const projects: { readonly [K in StarterWorkspace | O]?: TypeProject<O> } =
		layout.typeProjects[check];
	const selected =
		files === undefined
			? Object.values<TypeProject<O> | undefined>(projects)
			: files.map((file) => projects[locateOwner(layout, file)[0]]);
	const runs = new Map<string, TypeProject<O>>();
	for (const project of selected) {
		if (project) runs.set(`${project.runsIn}\0${project.args.join('\0')}`, project);
	}
	return [...runs.values()];
}

/** The type project configs, repository-relative, in the order the type checks run. */
export function typeProjectConfigs<O extends Owner>(layout: CheckLayout<O>): string[] {
	return [
		...new Set(
			TYPE_CHECKS.flatMap((check) =>
				typeRuns(layout, check).map(
					(project) => layout.owners[project.runsIn].directory + project.config
				)
			)
		)
	];
}

/** The locale catalog `file` is in `layout`, or `undefined` when it is none. */
function localeCatalogFor<O extends Owner>(
	layout: CheckLayout<O>,
	file: string
): LocaleCatalog | undefined {
	const [, checks, relative] = locateOwner(layout, file);
	if (checks.localeCatalogs === undefined || !relative.startsWith(checks.localeCatalogs)) {
		return undefined;
	}
	const code = /^([^/]+)\.json$/.exec(relative.slice(checks.localeCatalogs.length))?.[1];
	return code === undefined ? undefined : localeCatalogOf(code);
}

/**
 * The candidates of a full banned-pattern scan, repository-relative: the files below every
 * source directory and every shipped-text directory of an owner, and each file a shipped-text
 * rule names.
 */
function bannedPatternScanSet<O extends Owner>(layout: CheckLayout<O>): string[] {
	const directories = new Set<string>();
	const files = new Set<string>();
	for (const checks of Object.values<OwnerChecks>(layout.owners)) {
		for (const source of checks.sources ?? []) directories.add(checks.directory + source);
		for (const rule of checks.shippedText ?? []) {
			if ('file' in rule) files.add(checks.directory + rule.file);
			else directories.add(checks.directory + rule.under);
		}
	}
	const outermost = [...directories]
		.filter(
			(directory) =>
				![...directories].some((other) => other !== directory && directory.startsWith(other))
		)
		.sort();
	const scanned = outermost.flatMap((directory) => {
		const cwd = path.join(REPO_ROOT, directory);
		if (!existsSync(cwd)) return [];
		return [
			...new Bun.Glob('**/*.{svelte,ts,json,md,txt,svg,webmanifest,html}').scanSync({ cwd })
		].map((file) => directory + toPosix(file));
	});
	const named = [...files].filter(
		(file) =>
			!outermost.some((directory) => file.startsWith(directory)) &&
			existsSync(path.join(REPO_ROOT, file))
	);
	return [...scanned, ...named];
}

/**
 * Which checks are responsible for a repo-relative path. The only place a file set is
 * derived from the path itself, so a check cannot disagree with the ledger about its own
 * scope, and a new check has to declare a route to be accounted for. A check the layout
 * routes reads a path when the route of the path's owner names it; the rest are the same
 * for every owner.
 *
 * Prettier is the one route that is not a path predicate, because the mapping from
 * filename to parser belongs to Prettier and moves when Prettier moves. It is resolved
 * by prettierFormattableFiles() below and reaches the ledger through filesFor().
 */
export function routesOf<O extends Owner>(layout: CheckLayout<O>) {
	const routed = (check: RoutedCheck) => (file: string) => {
		const [, checks, relative] = locateOwner(layout, file);
		const route = checks.routes[check];
		return (
			route !== undefined &&
			matchesRule(route.paths, relative) &&
			!matchesRule(route.except ?? [], relative)
		);
	};
	const inSources = (file: string, name: RegExp) => {
		const [, checks, relative] = locateOwner(layout, file);
		return (checks.sources ?? []).some(
			(source) => relative.startsWith(source) && name.test(relative.slice(source.length))
		);
	};
	const shippedText = (file: string) => {
		const [, checks, relative] = locateOwner(layout, file);
		return (
			matchesRule(checks.shippedText ?? [], relative) || inSources(file, layout.sourceShippedText)
		);
	};
	const proseKind = (file: string): ProseKind | null =>
		proseKindForFile(file, localeCatalogFor(layout, file));
	return {
		isShippedText: shippedText,
		proseKind,
		routes: {
			misspell: (f: string) =>
				!CONFIG.misspell.ignore.some((i) => f.includes(i)) && routed('misspell')(f),
			'banned-patterns': (f: string) => inSources(f, BANNED_PATTERN_SOURCE) || shippedText(f),
			'literal-control-char': (f: string) => /\.(md|txt)$/.test(f) && !f.startsWith('scratch/'),
			'english-prose': (f: string) => proseKind(f) !== null,
			'knowledge-placement': (f: string) => matchesKnowledgeCandidate(knowledgePolicy, f),
			eslint: (f: string) => isJavaScriptSourceFile(f) && routed('eslint')(f),
			// svelteFiles is a subset of jsTsSvelteFiles, so this one predicate covers both
			'svelte-check': (f: string) => /\.(js|ts|svelte)$/.test(f) && routed('svelte-check')(f),
			'cli-types': routed('cli-types'),
			'skill-types': routed('skill-types'),
			'script-types': routed('script-types'),
			convex: routed('convex')
		}
	} as const;
}

type Routed = ReturnType<typeof routesOf>;
type Routes = Routed['routes'];

const FLAT_ROUTED: Routed = routesOf(FLAT_CHECK_LAYOUT);
export const ROUTES: Routes = FLAT_ROUTED.routes;

export function creatorPackageState<O extends Owner>(layout: CheckLayout<O>): 'present' | 'absent' {
	const creator = layout.owners['create-saas-starter'];
	const child = path.join(REPO_ROOT, creator.directory);
	const workflow = path.join(REPO_ROOT, '.github/workflows/create-saas-starter.yml');
	const root = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as unknown;
	if (!root || typeof root !== 'object' || Array.isArray(root)) {
		fail('Invalid root package.json: expected a manifest object.');
	}
	const scripts = (root as { scripts?: unknown }).scripts;
	if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) {
		fail('Invalid root package.json: expected scripts.');
	}
	const commands = scripts as Record<string, unknown>;
	const names = creator.rootScripts;
	const dispatch = MAINTAINER_CLI_SCRIPTS.filter((name) => Object.hasOwn(commands, name));
	const invoked = Object.values(commands).some(
		(command) => typeof command === 'string' && referencesMaintainerCli(command)
	);
	const inspect = (target: string): ReturnType<typeof lstatSync> | undefined => {
		try {
			return lstatSync(target);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
			throw error;
		}
	};
	const childStat = inspect(child);
	const workflowStat = inspect(workflow);
	if (!childStat && !workflowStat && dispatch.length === 0 && !invoked) return 'absent';
	if (
		!childStat?.isDirectory() ||
		childStat.isSymbolicLink() ||
		!workflowStat?.isFile() ||
		workflowStat.isSymbolicLink() ||
		dispatch.length !== names.length ||
		!names.every((name) => typeof commands[name] === 'string') ||
		(names.length > 0 &&
			(typeof commands.postinstall !== 'string' ||
				!commands.postinstall.startsWith('bun run install:cli && ') ||
				typeof commands.test !== 'string' ||
				!commands.test.includes(' && bun run test:cli && ')))
	) {
		fail(
			'Inconsistent creator package: maintain all CLI scripts, workflow, and child, or remove them together during setup.'
		);
	}
	const manifest = inspect(path.join(child, 'package.json'));
	if (!manifest?.isFile() || manifest.isSymbolicLink()) {
		fail('Inconsistent creator package: child package.json is missing or invalid.');
	}
	let childScripts: object = {};
	try {
		const parsed = JSON.parse(readFileSync(path.join(child, 'package.json'), 'utf8')) as unknown;
		const declared =
			parsed && typeof parsed === 'object' && !Array.isArray(parsed)
				? (parsed as { scripts?: unknown }).scripts
				: undefined;
		if (
			!declared ||
			typeof declared !== 'object' ||
			Array.isArray(declared) ||
			Object.values(declared).some((command) => typeof command !== 'string')
		)
			throw new Error('Invalid child scripts');
		childScripts = declared;
	} catch {
		fail('Inconsistent creator package: child package.json is malformed.');
	}
	const missing = creator.ownScripts.filter((name) => !Object.hasOwn(childScripts, name));
	if (missing.length > 0) {
		fail(`Inconsistent creator package: its package.json lacks the scripts ${missing.join(', ')}.`);
	}
	return 'present';
}

/**
 * Refuse a varlock install that bun.lock does not resolve. The SvelteKit sync step loads the
 * Vite config, whose varlock plugin rewrites the tracked `src/varlock-env.d.ts`, and postinstall
 * rewrites it and `src/lib/confect/convex-env.d.ts` the same way. Their bytes follow the varlock
 * version: 1.24.0 swapped the `// @ts-nocheck` and `/* eslint-disable *\/` header lines. CI
 * installs from bun.lock, so typings a stale install wrote fail its source identity check.
 * A project whose lockfile has no varlock entry has nothing to compare.
 */
function assertVarlockMatchesLockfile(): void {
	const lockfile = path.join(REPO_ROOT, 'bun.lock');
	if (!existsSync(lockfile)) return;
	const locked = /^\s*"varlock": \["varlock@([^"]+)"/m.exec(readFileSync(lockfile, 'utf8'))?.[1];
	if (!locked) return;
	const manifest = path.join(REPO_ROOT, 'node_modules', 'varlock', 'package.json');
	const installed = existsSync(manifest)
		? (JSON.parse(readFileSync(manifest, 'utf8')) as { version?: unknown }).version
		: undefined;
	if (installed === locked) return;
	fail(
		`node_modules has ${typeof installed === 'string' ? `varlock ${installed}` : 'no varlock'}, but bun.lock resolves varlock ${locked}.`,
		'  varlock writes the tracked env typings with the installed version, and CI regenerates\n' +
			'  them from bun.lock. Run `bun install --frozen-lockfile`, then retry.'
	);
}

/** The ignore files Prettier's CLI consults unless --ignore-path overrides them. */
const PRETTIER_IGNORE_FILES = ['.gitignore', '.prettierignore'];

/**
 * The files Prettier would actually format, answered by Prettier.
 *
 * A hand-kept extension grammar would copy a table Prettier owns and drift from it:
 * README.markdown, .babelrc, .geojson and .mjml are all formatted by Prettier, and a
 * grammar that misses them makes a file-scoped run skip them and report success.
 *
 * Configuration resolution is part of the routing answer. A parser override can make a
 * filename with no built-in language format-capable, and classifying with `resolveConfig:
 * false` would remove it from a computed list that the real CLI rejects as unformatted.
 * The config and plugins are project-owned executable inputs that the formatter itself runs;
 * classification must use the same ones. Ignore files are consulted for the same reason: a
 * file the command skips is not work this run may claim.
 */
export async function prettierFormattableFiles(
	files: string[],
	cwd = REPO_ROOT
): Promise<string[]> {
	const candidates = files.filter((file) => !isPrettierAlwaysIgnoredPath(file));
	if (candidates.length === 0) return [];
	const ignorePath = PRETTIER_IGNORE_FILES.map((file) => path.join(cwd, file));
	// `getFileInfo` reads ignore files and may load parser metadata. One promise per path
	// would make a full-format preflight retain an ignored generated tree at once, roughly
	// doubling the peak memory of direct Prettier in the reproducer. Only as many
	// classifications run as the host can run in parallel; result slots preserve order.
	const infos: Array<Awaited<ReturnType<typeof getFileInfo>> | undefined> = Array.from({
		length: candidates.length
	});
	let cursor = 0;
	await Promise.all(
		Array.from({ length: Math.min(candidates.length, availableParallelism()) }, async () => {
			while (cursor < candidates.length) {
				const index = cursor++;
				infos[index] = await getFileInfo(path.resolve(cwd, candidates[index]!), {
					ignorePath,
					resolveConfig: true
				});
			}
		})
	);
	return candidates.filter((file, index) => {
		const info = infos[index]!;
		if (info.ignored) return false;
		return info.inferredParser !== null;
	});
}

export function authoredTextFiles(files: string[], routes: Routes = ROUTES): string[] {
	return files.filter((file) => routes['literal-control-char'](file) && !isIgnoredPath(file));
}

export function spellcheckFiles(files: string[], routes: Routes = ROUTES): string[] {
	return files.filter((file) => routes.misspell(file) && !isIgnoredPath(file));
}

/** The files of `files` the English prose check reads, each with its kind of prose. */
export function englishProseFiles(
	files: string[],
	proseKind: Routed['proseKind'] = FLAT_ROUTED.proseKind
): ProseFile[] {
	return files.flatMap((file) => {
		const kind = proseKind(file);
		return kind === null || isIgnoredPath(file) ? [] : [[file, kind] as const];
	});
}

export async function englishProseFindings(
	files: readonly ProseFile[],
	readText: (file: string) => Promise<string> = (file) =>
		Bun.file(path.resolve(REPO_ROOT, file)).text()
): Promise<EnglishFinding[]> {
	const findings: EnglishFinding[] = [];
	for (const [file, kind] of files) {
		findings.push(...checkEnglishText(file, await readText(file), kind));
	}
	return findings;
}

type CheckId = keyof Routes | 'prettier';
const CHECK_IDS: CheckId[] = [...(Object.keys(ROUTES) as Array<keyof Routes>), 'prettier'];
const LINT_CHECKS: CheckId[] = [
	'misspell',
	'banned-patterns',
	'literal-control-char',
	'english-prose',
	'knowledge-placement',
	'prettier',
	'eslint'
];
const TYPE_CHECKS: TypeCheck[] = [
	'svelte-check',
	'cli-types',
	'skill-types',
	'script-types',
	'convex'
];

/** Source extensions a TypeScript program can read, plus Svelte components. */
const TYPE_SOURCE = /\.(?:[cm]?[jt]sx?|svelte)$/;

/**
 * The named source files that no type-checked project reads, answered by TypeScript.
 *
 * The type routes pick a check by extension or prefix, and the check then reads only what
 * its tsconfig includes plus whatever those files import. A standalone root `probe.ts`
 * reaches svelte-check by extension, the generated SvelteKit project never includes it,
 * and without this the ledger would report a whole-project type check over a file it never
 * read (#929).
 *
 * Membership is the program, not the include list: svelte-check reports errors in
 * `scripts/dev-ports.ts` because `vite.config.ts` imports it, so a root-only answer would
 * reject a file the check does cover. The include lists are consulted first because they
 * are cheap, and a program is built only while some named file is still unaccounted for.
 * Svelte components count as project files the way svelte-check parses the config, but
 * their imports are not followed, so a module reachable only from a component is rejected.
 *
 * The program reads every file under `node_modules` as empty, because only repository files
 * decide the answer and parsing every resolved declaration dominates its time and memory. A
 * repository file reachable only through a `node_modules` declaration is therefore rejected.
 *
 * Both sides are compared as canonical paths. resolveInputs() names a symbolic link by its
 * target, while TypeScript lists a link under its own name, so an included link would
 * otherwise reject the very file it points to.
 *
 * `configs` are the TypeScript project configs the type checks read. A missing config is
 * skipped, because the check that owns it already fails or is skipped on its own.
 */
export async function filesOutsideTypeProjects(
	files: string[],
	configs = typeProjectConfigs(FLAT_CHECK_LAYOUT),
	cwd = REPO_ROOT
): Promise<string[]> {
	if (files.length === 0) return [];
	const { default: ts } = await import('typescript');
	const relative = (file: string): string => {
		let canonical = path.resolve(cwd, file);
		try {
			canonical = realpathSync(canonical);
		} catch (error) {
			if (!isMissingPathError(error)) throw error;
		}
		return toPosix(path.relative(cwd, canonical));
	};
	const message = (diagnostic: Diagnostic): string =>
		ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ');
	const projects = configs
		.filter((config) => existsSync(path.join(cwd, config)))
		.map((config) => {
			const parsed = ts.getParsedCommandLineOfConfigFile(
				path.join(cwd, config),
				undefined,
				{
					...ts.sys,
					onUnRecoverableConfigFileDiagnostic: (diagnostic) =>
						fail(`Cannot read TypeScript project ${config}: ${message(diagnostic)}`)
				},
				undefined,
				undefined,
				[{ extension: 'svelte', isMixedContent: true, scriptKind: ts.ScriptKind.Deferred }]
			);
			const [error] = parsed?.errors ?? [];
			if (!parsed || error) {
				fail(
					`Cannot read TypeScript project ${config}${error ? `: ${message(error)}` : '.'}`,
					'  Type coverage of the named files is decided by this project, so the run stops.'
				);
			}
			return parsed;
		});

	const roots = new Set(projects.flatMap((project) => project.fileNames.map(relative)));
	let remaining = files.filter((file) => !roots.has(file));
	for (const project of projects) {
		if (remaining.length === 0) break;
		const host = ts.createCompilerHost(project.options);
		const getSourceFile = host.getSourceFile.bind(host);
		host.getSourceFile = (fileName, languageVersion, ...rest) =>
			toPosix(path.relative(cwd, fileName)).split('/').includes('node_modules')
				? ts.createSourceFile(fileName, '', languageVersion)
				: getSourceFile(fileName, languageVersion, ...rest);
		const program = ts.createProgram({
			rootNames: project.fileNames,
			options: project.options,
			projectReferences: project.projectReferences,
			host
		});
		const read = new Set(program.getSourceFiles().map((source) => relative(source.fileName)));
		remaining = remaining.filter((file) => !read.has(file));
	}
	return remaining;
}

type Mode = 'files' | 'staged' | 'full';

/** Keep structured command lines below Windows' process argument limit. */
export function argumentBatches(
	files: string[],
	baseArguments: string[] = [],
	maxCharacters = 24_000,
	maxFiles = 100
): string[][] {
	const batches: string[][] = [];
	let batch: string[] = [];
	let characters = baseArguments.reduce((total, argument) => total + argument.length + 1, 0);

	for (const file of files) {
		const added = file.length + 1;
		if (batch.length > 0 && (batch.length >= maxFiles || characters + added > maxCharacters)) {
			batches.push(batch);
			batch = [];
			characters = baseArguments.reduce((total, argument) => total + argument.length + 1, 0);
		}
		batch.push(file);
		characters += added;
	}
	if (batch.length > 0) batches.push(batch);
	return batches;
}

export function usesAssertOnlyChecks(ciMode: boolean, mode: Mode): boolean {
	return ciMode || mode === 'staged';
}
type Outcome =
	| { kind: 'ran'; files: number | 'project' }
	| { kind: 'skipped'; reason: string; suppressed: boolean };

/**
 * What the run actually did. The success banner is printed from this, so "All checks
 * passed!" is never a claim with nothing behind it.
 *
 * `suppressed` separates "this check had files but was switched off" (--scope, or
 * misspell not installed) from "this check had no files". Only the second counts
 * against a zero-work run. Conflating them would red-flag a legitimate `--scope types`
 * run on a docs-only list, and a gate that cries wolf gets bypassed.
 */
class Ledger {
	readonly named: number;
	readonly files: string[];
	readonly ignored: string[];
	private readonly touched: string[];
	private readonly formattable: Set<string>;
	private readonly outcomes = new Map<string, Outcome>();
	private readonly honestNoWork: string[] = [];

	constructor(
		readonly mode: Mode,
		private readonly routes: Routes,
		inputs: string[],
		/** The inputs Prettier reported a parser for. See prettierFormattableFiles(). */
		formattable: string[] = [],
		/** Paths the change removed from the final index: deletions and rename sources. */
		removed: string[] = []
	) {
		this.named = inputs.length;
		this.ignored = inputs.filter(isIgnoredPath);
		this.files = inputs.filter((f) => !this.ignored.includes(f));
		this.touched = [...new Set([...this.files, ...removed.filter((f) => !isIgnoredPath(f))])];
		this.formattable = new Set(formattable);
	}

	/**
	 * File-scoped checks read what survives. The type checks are project-driven: routed paths
	 * decide only whether they start, and then they check the whole project. Gated on
	 * surviving files, `git rm` of an imported module, the change most likely to break the
	 * project typecheck, could never start one, and neither could a rename to a non-source name.
	 */
	filesFor(id: CheckId): string[] {
		if (id === 'prettier') return this.files.filter((file) => this.formattable.has(file));
		const typeCheck = (TYPE_CHECKS as readonly CheckId[]).includes(id);
		return (typeCheck ? this.touched : this.files).filter(this.routes[id]);
	}

	/**
	 * Surviving named source files, whether or not a type route claims them. A route decides
	 * only whether a project check starts, so asking it first would let `src/probe.mts` beside
	 * a routed file pass without any project reading it; filesOutsideTypeProjects() decides.
	 */
	typeSources(): string[] {
		return this.files.filter((file) => TYPE_SOURCE.test(file));
	}

	ran(id: string, files: number | 'project' = 'project'): void {
		this.outcomes.set(id, { kind: 'ran', files });
	}

	skipped(id: string, reason: string, suppressed = false): void {
		this.outcomes.set(id, { kind: 'skipped', reason, suppressed });
	}

	/**
	 * Records a reason this run legitimately had nothing to do.
	 *
	 * The zero-work invariant asks whether a check could have run over the named files. A
	 * `--scope format` run over files Prettier does not format is the caller's answer, not a
	 * hole in the gate. A deletion-only staged change is the other legal zero: no deleted
	 * bytes exist in the final index to check, while the final-index knowledge scan still
	 * verifies that removing their paths broke no links. Nothing else may call this.
	 */
	noWork(reason: string): void {
		this.honestNoWork.push(reason);
	}

	/**
	 * Whether a file-scoped check consumed the caller's files. The always-on project checks
	 * (oxlint, build-emails, Autumn config) are not counted: they run whatever you pass, so
	 * they can never earn green on the caller's behalf, and counting them would let a
	 * zero-file run scroll plausible output past everyone.
	 */
	private consumedAnything(): boolean {
		return CHECK_IDS.some((id) => {
			const outcome = this.outcomes.get(id);
			return outcome?.kind === 'ran' && outcome.files !== 0;
		});
	}

	private suppressedWork(): boolean {
		return [...this.outcomes.values()].some((o) => o.kind === 'skipped' && o.suppressed);
	}

	/** The invariant: name files, and the run may only be green if it can point at work it did on them. */
	assertWorkPerformed(scopeLabel: string): void {
		if (this.mode === 'full') {
			// The full-project form of the same failure: a broken project glob would print
			// "Scanned 0 files" with no banned patterns found and go green.
			for (const [id, outcome] of this.outcomes) {
				if (outcome.kind === 'ran' && outcome.files === 0) {
					fail(`Full-project run: "${id}" matched 0 files — its project glob is broken.`);
				}
			}
			return;
		}

		if (this.consumedAnything()) return;

		// Zero work on the named files. A few reasons are honest; anything else is the bug.
		const honest: string[] = [...this.honestNoWork];
		if (this.named > 0 && this.ignored.length === this.named) {
			honest.push(`all ${this.named} input(s) are excluded by CONFIG.ignorePaths`);
		}
		if (this.suppressedWork()) {
			honest.push(`every check covering them is switched off (scope: ${scopeLabel})`);
		}

		if (honest.length === 0) {
			fail(
				`${this.named} file(s) named, and no check ran over any of them.`,
				`  No check in the active scope (${scopeLabel}) is responsible for them, so nothing\n` +
					'  was verified.\n' +
					'  A run that checks nothing must not report success.'
			);
		}

		console.log(`${colors.yellow}NO WORK: ${honest.join('; ')}.${colors.reset}`);
	}

	summary(): void {
		for (const [id, outcome] of this.outcomes) {
			const detail =
				outcome.kind === 'skipped'
					? `${colors.yellow}skipped — ${outcome.reason}${colors.reset}`
					: outcome.files === 'project'
						? 'whole project'
						: `${outcome.files} file(s)`;
			console.log(`  ${id.padEnd(16)} ${detail}`);
		}
		if (this.ignored.length > 0) {
			console.log(
				`  ${'(ignored)'.padEnd(16)} ${this.ignored.length} input(s) — CONFIG.ignorePaths`
			);
		}
	}
}

function parseCli() {
	const parsed = (() => {
		try {
			return parseArgs({
				args: Bun.argv,
				options: {
					staged: { type: 'boolean', default: false },
					ci: { type: 'boolean', default: false },
					scope: { type: 'string' },
					'files-from': { type: 'string' }
				},
				// A lenient parser would swallow every typo: `--scop lint` would leak its value into
				// the positionals as a bogus file, and `--CI` would downgrade CI's assert mode into fix
				// mode, where prettier switches from --check to --write and rewrites the source it is
				// supposed to assert on, then reports success. An unrecognized flag is a hard error.
				strict: true,
				allowPositionals: true
			});
		} catch (error) {
			return fail(`Bad arguments: ${(error as Error).message.split('. To specify')[0]}`, USAGE);
		}
	})();

	const { values, positionals } = parsed;
	const stagedOnly = values.staged ?? false;
	const ciMode = values.ci ?? false;
	const scope = values.scope as 'lint' | 'types' | 'format' | 'compat' | undefined;
	const filesFrom = values['files-from'];

	if (scope && !['lint', 'types', 'format', 'compat'].includes(scope)) {
		fail(`Invalid --scope value: "${scope}". Use "lint", "types", "format", or "compat".`);
	}

	// The first two positionals are the bun runtime and the script path
	const rawPositionals = positionals.slice(2);

	if (filesFrom !== undefined && rawPositionals.length > 0) {
		fail('--files-from and explicit file arguments are mutually exclusive.');
	}
	if (stagedOnly && (rawPositionals.length > 0 || filesFrom !== undefined)) {
		fail(
			'--staged cannot be combined with file arguments.',
			'  They select different sets. Positionals used to win silently, so --staged was\n' +
				'  ignored and the auto-fixes were never re-staged.'
		);
	}

	// Mode follows what was asked for, not what survived filtering.
	const mode: Mode =
		filesFrom !== undefined || rawPositionals.length > 0 ? 'files' : stagedOnly ? 'staged' : 'full';

	if (scope === 'compat' && mode !== 'full') {
		fail(
			'--scope compat only supports a full-project run; omit --staged, file arguments, and --files-from.'
		);
	}

	// A staged run must end by proving the checked bytes are still the staged bytes, and
	// that closing argument belongs to the lint-and-types path that owns it. Instead of a
	// second exit, the combination is refused, and --staged stays a lint consumer.
	//
	// `--files-from` over the staged names is not a substitute, and the diagnostic must not
	// read as one. It names paths, and every checker then reads the working tree: stage an
	// unformatted file, format only the working copy, and a gate built that way passes while
	// the unformatted blob is what gets committed. This scope is a push gate over paths that
	// exist on disk, and there is no index-exact formatting mode.
	if (scope === 'format' && mode === 'staged') {
		fail(
			'--scope format does not support --staged.',
			'  It formats a full project or a named file list, always as the files are on disk.\n' +
				'  A gate over index bytes belongs to --staged, which the lint scope owns.'
		);
	}

	return { ciMode, scope, mode, rawPositionals, filesFrom };
}

type CommandLine = [command: string, args: string[], options: { readonly cwd: string }];

/**
 * The one failure policy for a finished command: `null` means it could not start (or its
 * output could not be written), which exits 1; a nonzero status exits with that status.
 */
function reportCommandOutcome(
	command: string,
	args: string[],
	result: SanitizedCommandResult | null
): void {
	if (result === null) {
		console.error(
			`${colors.red}Command could not start: ${sanitizeTerminalField(command)}${colors.reset}`
		);
		process.exit(1);
	}

	if (result.status !== 0) {
		const invocation = sanitizeTerminalField(`${command} ${args.join(' ')}`);
		console.error(`${colors.red}Command failed: ${invocation}${colors.reset}`);
		process.exit(result.status ?? 1);
	}
}

export async function runCommand(
	command: string,
	args: string[],
	options?: SanitizedCommandOptions
): Promise<void> {
	const result = await runSanitizedCommand(command, args, options).catch(() => null);
	reportCommandOutcome(command, args, result);
}

/**
 * Process groups of started commands. A group stays listed after its leader exits, because
 * a descendant can outlive the leader; `finish()` drops only a group that is already empty.
 */
const startedGroups = new Set<number>();

function killStartedGroups(): void {
	for (const pgid of startedGroups) {
		try {
			process.kill(-pgid, 'SIGKILL');
		} catch (error) {
			// ESRCH: the group is gone. EPERM: no permission to signal it. Either way the exit
			// status stays the one the run chose, and the other groups are still signalled.
			const code = (error as NodeJS.ErrnoException).code;
			if (code !== 'ESRCH' && code !== 'EPERM') throw error;
		}
	}
}

/**
 * Start a command now and report it later, at its step: nothing it prints and none of its
 * failure lines appear before `finish()`, which forwards its output and reports its outcome
 * the way `runCommand` does, keeping each stream's order. Its process group is killed when
 * this process exits, so an earlier step's `process.exit` leaves no orphan. POSIX only.
 */
export function startCommand(
	command: string,
	args: string[],
	options: Pick<SanitizedCommandOptions, 'cwd' | 'stdout' | 'stderr' | 'githubActions'> = {}
): { finish(): Promise<void> } {
	if (!process.listeners('exit').includes(killStartedGroups)) {
		process.on('exit', killStartedGroups);
	}
	let release = (): void => {};
	const released = new Promise<void>((resolve) => (release = resolve));
	let group: number | undefined;
	const outcome = runSanitizedCommand(command, args, {
		...options,
		heldUntil: released,
		onProcessGroup: (pgid) => {
			group = pgid;
			startedGroups.add(pgid);
		}
	}).catch(() => null);
	return {
		async finish() {
			release();
			const result = await outcome;
			if (group !== undefined) {
				try {
					process.kill(-group, 0);
				} catch (error) {
					// Only ESRCH shows the group is empty; any other answer keeps it on the kill list.
					if ((error as NodeJS.ErrnoException).code === 'ESRCH') startedGroups.delete(group);
				}
			}
			reportCommandOutcome(command, args, result);
		}
	};
}

/**
 * Every glob metacharacter, spelled as a one-character class rather than backslash-escaped.
 *
 * Prettier resolves an argument as a path first and expands it as a glob only once that
 * path is gone, which lets a vanished file quietly match a neighbour: measured with
 * Prettier 3.9.5, `scripts/[ab].ts` checks `scripts/a.ts` and exits 0 after the named file
 * is deleted, while the escaped form exits 2 with "No files matching the pattern".
 *
 * `+` is in the list because it quantifies whatever precedes it, and after an escape that
 * is the class rather than a literal: measured, `[+.ts` escaped to `[[]+.ts` matched the
 * neighbouring `[.ts` and exited 0 while the requested file stayed unformatted.
 *
 * The escape cannot be a backslash. Prettier hands an unresolvable argument to
 * `normalizeToPosix`, which on Windows replaces every backslash with a slash
 * (prettier/internal/legacy-cli.mjs), so a backslash-escaped SvelteKit route such as
 * `src/routes/[[lang]]/(auth)/+page.svelte` would arrive with its escapes stripped and
 * match nothing. A character class survives that rewrite, and it is also inert to the
 * `path.resolve` Prettier runs before its own `lstat`, where a backslash is a separator.
 */
const GLOB_CLASS_ESCAPES = new Map<string, string>([
	['*', '[*]'],
	['+', '[+]'],
	['?', '[?]'],
	['[', '[[]'],
	['(', '[(]'],
	[')', '[)]'],
	['{', '[{]'],
	['}', '[}]'],
	['|', '[|]']
]);

/**
 * For a stable filesystem snapshot, turns a repository path into a glob pattern that can
 * only match that same path. Synchronized mutations between this check and child launch are
 * tracked in #875 and require a file-descriptor or stdin formatter path, not more escaping.
 *
 * `!`, `]`, a literal backslash and a double quote take an extglob rather than a class.
 * `[!]` opens a negated class and the last two cannot appear inside one. `./` is not an
 * option for the `!`: measured with Prettier 3.9.5, `./!a[[]b[]].ts` still reads as a
 * negation, so a run whose named file vanished matches every other root file and exits
 * 0, while `@(!)a[[]b[]].ts` exits 2 with "No files matching the pattern". A backslash and
 * a quote are unrepresentable in a Windows filename, so those two branches are reachable on
 * POSIX alone, where Prettier's `normalizeToPosix` is the identity.
 *
 * `]` is the one that has to be an extglob for a reason outside its own escape. The POSIX
 * form `[]]` is correct on its own, and it composes wrongly with the `{` and `}` classes
 * because fast-glob runs `micromatch.braces()` over the whole pattern before picomatch sees
 * it, and that pass reads the braces inside `[{]` and `[}]` as a brace expression. Measured
 * with Prettier 3.9.5: `[]][{][}].ts` selected the neighbouring `{}.ts` and reported it
 * clean, and `[{][]][}].ts` and `[{][}][]].ts` matched nothing at all. Over every ordered
 * triple of the ten metacharacters plus `!`, `\\` and `"`, the class form fails those three
 * and the extglob form fails none.
 */
export function prettierLiteralPattern(file: string): string {
	let pattern = '';
	for (const character of file) {
		if (character === '\\') pattern += '@(\\\\)';
		else if (character === '"') pattern += '@(\\")';
		else if (character === '!') pattern += '@(!)';
		else if (character === ']') pattern += '@(])';
		else pattern += GLOB_CLASS_ESCAPES.get(character) ?? character;
	}
	// The pattern is only unambiguous while no file is named exactly like it. Prettier
	// resolves an argument as a path before expanding it, so a repository holding both
	// `[ab].ts` and `[[]ab[]].ts` would check the second and report on the first. Nothing
	// downstream could tell, since the ledger counts the path that was asked for.
	if (pattern !== file && existsSync(path.join(REPO_ROOT, pattern))) {
		fail(
			`Two repository paths collide under formatter escaping: ${formatPathForDiagnostic(file)}`,
			`  Its escaped pattern names a second real file (${formatPathForDiagnostic(pattern)}),\n` +
				'  and Prettier would check that one instead. Rename either path.'
		);
	}
	return pattern;
}

/**
 * One Prettier contract, whether the run names files or the whole project. A full run
 * with BUN_LINT_BINARY set uses that build's `bun fmt` instead; see runFormatter().
 *
 * Both Prettier invocations are built here so they agree about what a given file is.
 * Neither names a plugin, because .prettierrc declares them once and the formatter reads
 * it. --ignore-unknown makes a path Prettier has no parser for a skip in both runs instead
 * of a hard error in one.
 */
export function prettierArguments(formatFlag: '--check' | '--write', files?: string[]): string[] {
	const invocation = ['prettier', formatFlag, '--ignore-unknown'];
	// Everything after the separator is a path. Without it Prettier reads a leading-dash
	// filename as an option, discards it with a warning, finds nothing left to check and
	// exits 0, so a repository file named "--anything.ts" is never looked at.
	return files === undefined
		? [...invocation, '.']
		: [...invocation, '--', ...files.map(prettierLiteralPattern)];
}

function assertRegularFormatterPaths(files: string[]): void {
	for (const file of files) {
		let entry;
		try {
			entry = lstatSync(path.join(REPO_ROOT, file));
		} catch (error) {
			if (isMissingPathError(error)) {
				fail(`Named path disappeared before formatter launch: ${formatPathForDiagnostic(file)}.`);
			}
			throw error;
		}
		if (!entry.isFile()) {
			fail(`Named formatter path is not a regular file: ${formatPathForDiagnostic(file)}.`);
		}
	}
}

async function runFormatter(
	formatFlag: '--check' | '--write',
	cwd: string,
	files?: string[]
): Promise<void> {
	if (files === undefined) {
		// CI points this at the Bun build it lints with. Its `bun fmt` prints the same bytes as
		// the Prettier versions renovate.json holds for every file here, in a fraction of the
		// time. Naming Prettier's ignore files keeps it from also reading .git/info/exclude.
		const bun = process.env.BUN_LINT_BINARY;
		if (bun) {
			const ignorePaths = PRETTIER_IGNORE_FILES.flatMap((file) => ['--ignore-path', file]);
			await runCommand(bun, ['fmt', '--no-script', ...ignorePaths, formatFlag, '.'], { cwd });
		} else {
			await runCommand('bun', prettierArguments(formatFlag), { cwd });
		}
		return;
	}
	const baseArguments = prettierArguments(formatFlag, []);
	const patterns = files.map(prettierLiteralPattern);
	let offset = 0;
	for (const batch of argumentBatches(patterns, baseArguments)) {
		// Prettier silently drops FIFOs, sockets and other special files when another argument
		// matches, so the batch can exit 0 while the ledger counts a file it never checked.
		// Revalidate immediately before each launch, after parser and ignore classification.
		assertRegularFormatterPaths(files.slice(offset, offset + batch.length));
		offset += batch.length;
		await runCommand('bun', [...baseArguments, ...batch], { cwd });
	}
}

/**
 * The compatibility child gets a scrubbed environment, not an isolated one. Isolating here
 * would be irreversible: `isolatedGitEnv()` blanks the global and system config paths, and a
 * child cannot recover what its own environment no longer names. The checker needs that
 * configuration for its explicit baseline fetch, which relies on `url.*.insteadOf`, the
 * credential helper, the proxy and the CA bundle. A baseline reachable only through a URL
 * rewrite becomes unreachable once that configuration is removed, so the checker keeps it
 * for the explicit fetch. Isolation belongs to the child, which applies it per call. Partial-clone lazy
 * reads remain isolated and can fail closed when they need external transport
 * configuration; see #863 and `isolatedGitEnv()` in `convex-consumer-compat.ts`.
 */
export function compatibilityInvocation(
	ciMode = false,
	task: ResolvedCommand = resolveCommand(
		FLAT_CHECK_LAYOUT,
		FLAT_CHECK_LAYOUT.tasks['convex compat']
	)
) {
	const env = sanitizedGitEnv();
	if (ciMode) env.CI = 'true';
	return {
		command: process.execPath,
		args: [...task.args],
		options: { env, cwd: task.cwd } satisfies SanitizedCommandOptions
	};
}

/** Cross-platform via Bun.which */
function hasMisspell(): boolean {
	return Bun.which('misspell') !== null;
}

function printHeader(step: number, title: string): void {
	console.log(`${colors.bold}${step}. ${title}${colors.reset}`);
	console.log('======================================================');
}

/** The only path to a zero exit code. */
function finish(ledger: Ledger, scopeLabel: string): void {
	ledger.assertWorkPerformed(scopeLabel);
	console.log('======================================================');
	console.log(`${colors.green}All checks passed!${colors.reset}`);
	ledger.summary();
	console.log('======================================================');
	process.exitCode = 0;
}

export function literalControlCharacterViolations(file: string, text: string): string[] {
	return findLiteralControlCharacters(text).map(
		(finding) =>
			`${file}:${finding.line}:${finding.column + 1}: ${finding.data.codepoint} (${finding.data.category}) is written as a literal character. Remove it or replace it with visible whitespace; inside a string or template, write ${finding.data.escape}.`
	);
}

/** Runs the checks over the tree `layout` describes. */
export async function runStaticChecks<O extends Owner>(layout: CheckLayout<O>): Promise<void> {
	const { ciMode, scope, mode, rawPositionals, filesFrom } = parseCli();
	const { routes, isShippedText, proseKind } = routesOf(layout);
	const command = (line: LayoutCommand<O>): CommandLine => {
		const { cwd, args } = resolveCommand(layout, line);
		return ['bun', [...args], { cwd }];
	};
	const atRoot = { cwd: path.join(REPO_ROOT, layout.owners.root.directory) };
	const ranTypeProjects = new Set<string>();
	const runTypeCheck = async (
		check: TypeCheck,
		files: readonly string[],
		env?: NodeJS.ProcessEnv
	): Promise<boolean> => {
		const projects = typeRuns(layout, check, scopedMode ? files : undefined);
		for (const project of projects) {
			const key = `${project.runsIn}\0${project.args.join('\0')}`;
			if (ranTypeProjects.has(key)) continue;
			ranTypeProjects.add(key);
			const [bun, args, { cwd }] = command(project);
			await runCommand(bun, args, env ? { cwd, env } : { cwd });
		}
		return projects.length > 0;
	};

	const shouldRunLint = !scope || scope === 'lint';
	const shouldRunTypes = !scope || scope === 'types';
	const scopedMode = mode === 'files' || mode === 'staged';
	const assertMode = usesAssertOnlyChecks(ciMode, mode);
	const scopeLabel = scope ?? 'lint + types';

	// Caller-typed paths resolve against the invocation cwd; every later path is repository-relative.
	let inputs: string[] = [];
	// Staged mode keeps the exact Git paths and the complete starting index state.
	let stagedIndexPaths: string[] = [];
	let stagedRemovedPaths: string[] = [];
	let stagedDeletionOnly = false;
	let stagedIndexFingerprint: string | undefined;
	let stagedEnv: NodeJS.ProcessEnv | undefined;
	if (mode === 'files') {
		const raw = filesFrom !== undefined ? readFilesFrom(filesFrom) : rawPositionals;
		if (filesFrom !== undefined && raw.length === 0) {
			// The one channel that can carry an empty list. Positionals cannot say this
			// (`f()` and `f("")` are the same empty set), so the `"$FILES"` idiom would fake a
			// green run.
			console.log('No files to check (empty --files-from list)');
			process.exit(0);
		}
		assertSafePaths(raw);
		const baseDirectory = filesFrom !== undefined ? REPO_ROOT : process.cwd();
		inputs = resolveInputs(
			raw,
			filesFrom !== undefined ? `--files-from ${filesFrom}` : 'arguments',
			baseDirectory,
			scope === 'format'
				? (directory) => prettierTraversalPaths(directory, false, REPO_ROOT)
				: repositoryPaths,
			scope !== 'format'
		);
	}

	const creatorState =
		scope === 'format' || scope === 'compat' ? undefined : creatorPackageState(layout);

	if (mode === 'staged') {
		stagedEnv = stagedGitEnv(REPO_ROOT);
		stagedIndexFingerprint = activeGitIndexFingerprint(REPO_ROOT, stagedEnv);
		const stagedChanges = getStagedChanges(REPO_ROOT, stagedEnv);
		if (stagedChanges.length === 0) {
			console.log('No staged files to check');
			process.exit(0);
		}
		stagedDeletionOnly = stagedChanges.every((change) => change.status === 'D');
		const stagedDeletedPaths = stagedChanges
			.filter((change) => change.status === 'D')
			.map((change) => change.path);
		const stagedRenamedFromPaths = stagedChanges
			.filter((change) => change.status === 'R')
			.map((change) => change.previousPath!);
		stagedRemovedPaths = [...stagedDeletedPaths, ...stagedRenamedFromPaths];
		// The original index paths stay. resolveInputs realpaths symlinks, while later
		// comparisons must address the paths recorded by Git.
		stagedIndexPaths = getStagedFiles(REPO_ROOT, stagedEnv);
		assertSafePaths([...stagedIndexPaths, ...stagedRemovedPaths]);
		const transformed = stagedFilesWithContentAttributes(stagedIndexPaths, REPO_ROOT, stagedEnv);
		if (transformed.length > 0) {
			fail(
				'Git content transformations are unsupported in staged checks.',
				'  Disable filter, ident and working-tree-encoding for checked paths,\n' +
					'  then stage the intended bytes and retry so checks see the committed content.'
			);
		}
		inputs =
			stagedIndexPaths.length > 0
				? resolveInputs(stagedIndexPaths, 'the git index', REPO_ROOT)
				: [];
		if (
			stagedRemovedPaths.some(removedPathOnDisk) ||
			!stagedFilesMatchWorktree(stagedIndexPaths, REPO_ROOT, stagedEnv)
		) {
			fail(
				'Staged file contents differ from the worktree.',
				'  Run the checks in fix mode, review the result, stage the intended bytes,\n' +
					'  and retry the commit.'
			);
		}
	}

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
	const ledger = new Ledger(mode, routes, ledgerInputs, formattable, stagedRemovedPaths);
	if (stagedDeletionOnly) {
		ledger.noWork('staged changes only delete paths absent from the final index');
	}

	console.log('======================================================');
	console.log(
		mode === 'full'
			? `Static Checks (full project — ${scopeLabel})`
			: `Static Checks (${ledger.named} ${mode === 'staged' ? 'staged' : 'specified'} files — ${scopeLabel})`
	);
	console.log('======================================================\n');

	let step = 1;
	if (scope === 'compat') {
		printHeader(step, 'Convex consumer compatibility');
		const invocation = compatibilityInvocation(
			ciMode,
			resolveCommand(layout, layout.tasks['convex compat'])
		);
		await runCommand(invocation.command, invocation.args, invocation.options);
		ledger.ran('convex compat');
		console.log('\n');
		finish(ledger, scopeLabel);
		return;
	}

	if (scope === 'format') {
		printHeader(step, 'Code formatting');
		const files = ledger.filesFor('prettier');
		if (!scopedMode) {
			if (files.length === 0) {
				fail('Full-project format scope found no supported, nonignored files.');
			}
			await runFormatter('--check', atRoot.cwd);
			ledger.ran('prettier', files.length);
		} else if (files.length > 0) {
			await runFormatter('--check', atRoot.cwd, files);
			ledger.ran('prettier', files.length);
		} else {
			// Prettier is the only check in this scope, so it answers for the whole run: it would
			// skip every named file, either because it has no parser for it or because
			// .prettierignore or .gitignore excludes it. Failing would make a caller that passes a
			// mixed file list unusable.
			console.log(
				`No formatter work: Prettier formats none of the ${ledger.named} named file(s) ` +
					'(unknown file type, symbolic link, or excluded by .prettierignore or .gitignore).'
			);
			ledger.ran('prettier', 0);
			ledger.noWork(`Prettier formats none of the ${ledger.named} named file(s)`);
		}
		console.log('\n');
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

	// CI points this at a Bun build whose `bun lint` runs this ESLint config with the
	// Svelte rules in native code: https://github.com/stickerdaniel/bun/releases
	const bunLint = process.env.BUN_LINT_BINARY;
	const eslintFixArgs = assertMode ? [] : ['--fix'];
	const projectEslint: CommandLine = bunLint
		? [bunLint, ['lint', '--no-script', '--flavor=eslint', ...eslintFixArgs, '.'], atRoot]
		: ['bun', ['eslint', '.', '--concurrency', '2', ...eslintFixArgs], atRoot];
	const oxlint: CommandLine = ['bun', ['oxlint'], atRoot];
	const namedOwners = new Set(ledgerInputs.map((file) => layout.ownerOf(file)));
	const lintProjects = Object.entries(layout.lintProjects).map(
		([name, project]) =>
			({
				name,
				project,
				line: command(project),
				state:
					mode !== 'full' && !project.startedBy.some((owner) => namedOwners.has(owner))
						? 'no named file'
						: project.needsCreatorPackage && creatorState === 'absent'
							? 'no creator package'
							: 'starts'
			}) as const
	);

	// SvelteKit sync always runs, because lint and types both need it. Another run's sync of
	// this checkout can delete files this one is listing, so they take turns.
	assertVarlockMatchesLockfile();
	printHeader(step++, 'SvelteKit sync');
	await withSvelteKitSyncLock(
		REPO_ROOT,
		() => runCommand(...command(layout.tasks['svelte-kit sync'])),
		() => console.log(SVELTE_KIT_SYNC_WAIT_MESSAGE)
	);
	ledger.ran('svelte-kit sync');
	console.log('\n');

	// A full CI lint run only asserts, so no check in it writes a file another one reads. The
	// project-wide linters and the English prose workers start here and run beside the checks
	// before them; each still reports, and earns ledger credit, at its own step. Other runs
	// stay sequential: a fix run rewrites files that knip and oxlint read. An early exit kills
	// the started process groups, which Windows lacks, and a cancelled run leaves them to the
	// disposable GitHub Actions job, so a local `--ci` run stays sequential too.
	const startsEarly =
		shouldRunLint &&
		ciMode &&
		mode === 'full' &&
		process.platform !== 'win32' &&
		process.env.GITHUB_ACTIONS === 'true';
	const early = startsEarly
		? {
				eslint: startCommand(...projectEslint),
				oxlint: startCommand(...oxlint),
				lintProjects: new Map(
					lintProjects.flatMap(({ name, line, state }) =>
						state === 'starts' ? [[name, startCommand(...line)] as const] : []
					)
				),
				prose: startProseWorkers(englishProseFiles(fullExistingPaths, proseKind), 2, atRoot.cwd)
			}
		: undefined;

	// Lint group: misspell, banned patterns, prettier, eslint, oxlint, knip

	if (shouldRunLint) {
		printHeader(step++, 'Spell checking');
		if (hasMisspell()) {
			const files = scopedMode
				? ledger.filesFor('misspell')
				: spellcheckFiles(fullExistingPaths, routes);

			if (files.length === 0) {
				console.log('No files to spell check');
			} else {
				// Batches stay below command line length limits
				const chunkSize = 100;
				for (let i = 0; i < files.length; i += chunkSize) {
					await runCommand('misspell', ['-error', ...files.slice(i, i + chunkSize)], atRoot);
				}
			}
			ledger.ran('misspell', files.length);
		} else if (ciMode) {
			fail('ERROR: misspell is required in CI but not installed');
		} else {
			console.log(
				`${colors.yellow}WARNING: misspell not installed (skipping spell check)${colors.reset}`
			);
			console.log('Install with: go install github.com/client9/misspell/cmd/misspell@latest');
			ledger.skipped(
				'misspell',
				'not installed',
				scopedMode && ledger.filesFor('misspell').length > 0
			);
		}
		console.log('\n');

		printHeader(step++, 'Banned patterns');
		{
			const filesToScan = scopedMode
				? ledger.filesFor('banned-patterns')
				: bannedPatternScanSet(layout).filter(routes['banned-patterns']);

			const violations: string[] = [];
			for (const file of filesToScan) {
				const content = Bun.file(path.resolve(REPO_ROOT, file));
				const text = await content.text();
				const lines = text.split('\n');
				if (isShippedText(file)) {
					for (const line of middleDotOrEmDashLines(file, text)) {
						violations.push(
							`${file}:${line}: middle dot or em dash in shipped text (use a comma, colon, line break or spacing): ${lines[line - 1]!.trim()}`
						);
					}
					continue;
				}
				for (let i = 0; i < lines.length; i++) {
					const line = lines[i]!;
					if (CONFIG.bannedPatterns.deprecated.test(line)) {
						violations.push(`${file}:${i + 1}: deprecated token: ${line.trim()}`);
					}
					if (CONFIG.bannedPatterns.bareAnimateSpin.test(line)) {
						violations.push(
							`${file}:${i + 1}: bare animate-spin (use motion-safe:animate-spin): ${line.trim()}`
						);
					}
					if (CONFIG.bannedPatterns.staticSentryImport.test(line)) {
						violations.push(
							`${file}:${i + 1}: static @sentry/sveltekit import (lazy-load via #lib/monitoring/sentry; import type is allowed): ${line.trim()}`
						);
					}
					if (CONFIG.bannedPatterns.execSync.test(line)) {
						violations.push(
							`${file}:${i + 1}: execSync (use spawn-style argument arrays, see runCommand in scripts/process/command-runner.ts): ${line.trim()}`
						);
					}
					if (CONFIG.bannedPatterns.ungatedTolgeeApiKey.test(line)) {
						violations.push(
							`${file}:${i + 1}: ungated Tolgee apiKey (gate behind import.meta.env.DEV so it is stripped from production/preview bundles): ${line.trim()}`
						);
					}
				}
			}

			if (violations.length > 0) {
				console.error(`${colors.red}Found ${violations.length} banned pattern(s):${colors.reset}`);
				for (const violation of violations) {
					console.error(`  ${sanitizeTerminalField(violation)}`);
				}
				process.exit(1);
			}
			console.log(`Scanned ${filesToScan.length} files — no banned patterns found`);
			ledger.ran('banned-patterns', filesToScan.length);
		}
		console.log('\n');

		// Literal control and bidirectional-formatting characters in authored text.
		// ESLint covers code; this reaches source formats it does not parse.
		printHeader(step++, 'Literal control characters');
		{
			const files = scopedMode
				? ledger.filesFor('literal-control-char')
				: authoredTextFiles(fullExistingPaths, routes);
			const violations: string[] = [];
			for (const file of files) {
				const text = await Bun.file(path.resolve(REPO_ROOT, file)).text();
				violations.push(...literalControlCharacterViolations(file, text));
			}
			if (violations.length > 0) {
				for (const violation of violations)
					console.error(`${colors.red}${violation}${colors.reset}`);
				fail(`Found ${violations.length} literal control character violation(s).`);
			}
			console.log(
				`Scanned ${files.length} Markdown/text files — no literal control characters found`
			);
			ledger.ran('literal-control-char', files.length);
		}
		console.log('\n');

		// Conservative English-language policy for authored prose. Registered target locale
		// files are exact exemptions. Localized assertions in source stay outside the V1 source
		// scope, because only comments are inspected there. Ignored reports can be checked with
		// `bun scripts/check-english.ts --artifact <path>` or `--stdin-label <label>`.
		printHeader(step++, 'English prose');
		{
			const files = englishProseFiles(
				scopedMode ? ledger.filesFor('english-prose') : fullExistingPaths,
				proseKind
			);
			const findings = await (early?.prose.findings() ?? englishProseFindings(files));
			for (const finding of findings) {
				console.error(
					`${colors.red}${sanitizeTerminalField(formatEnglishFinding(finding))}${colors.reset}`
				);
			}
			if (findings.length > 0) {
				fail(`Found ${findings.length} clear non-English prose violation(s).`);
			}
			console.log(`Scanned ${files.length} files — no clear non-English prose found`);
			ledger.ran('english-prose', files.length);
		}
		console.log('\n');

		printHeader(step++, 'Code formatting');
		{
			const formatFlag = assertMode ? '--check' : '--write';
			const files = ledger.filesFor('prettier');
			if (!scopedMode) {
				await runFormatter(formatFlag, atRoot.cwd);
				ledger.ran('prettier', formattable.length);
			} else if (files.length > 0) {
				await runFormatter(formatFlag, atRoot.cwd, files);
				ledger.ran('prettier', files.length);
			} else {
				console.log('No files to format');
				ledger.ran('prettier', 0);
			}
		}
		console.log('\n');

		printHeader(step++, 'ESLint');
		{
			const files = ledger.filesFor('eslint');
			if (!scopedMode) {
				await (early?.eslint.finish() ?? runCommand(...projectEslint));
				ledger.ran('eslint');
			} else if (files.length > 0) {
				await runCommand('bun', ['eslint', ...eslintFixArgs, ...files], atRoot);
				ledger.ran('eslint', files.length);
			} else {
				console.log('No JS/TS/Svelte files to lint');
				ledger.ran('eslint', 0);
			}
		}
		console.log('\n');

		printHeader(step++, 'oxlint');
		await (early?.oxlint.finish() ?? runCommand(...oxlint));
		ledger.ran('oxlint');
		console.log('\n');

		// knip: unused files, exports and dependencies. Whole-project like oxlint and, like
		// oxlint, never counted by the ledger toward work on the caller's files. It needs the
		// generated email module from `bun install`'s postinstall, which CI runs first.
		// The staged pre-commit gate skips it: knip reads the working tree, so an untracked
		// scratch file would block an unrelated commit, and the hook stays a fast staged
		// lint. The pre-push file run and CI's lint scope still fail on new dead code.
		if (mode !== 'staged') {
			for (const { name, project, line, state } of lintProjects) {
				printHeader(step++, project.title);
				if (state === 'no named file') {
					console.log(`No named file of ${project.startedBy.join(', ')}`);
					ledger.skipped(name, 'no named file of its owners');
				} else if (state === 'no creator package') {
					console.log('Generated project has no creator package');
					ledger.skipped(name, 'creator package removed by setup');
				} else {
					await (early?.lintProjects.get(name)?.finish() ?? runCommand(...line));
					ledger.ran(name);
				}
				console.log('\n');
			}
		}
	}

	// Types group: build-emails, svelte-check and dedicated TypeScript projects

	if (shouldRunTypes) {
		// A types-only run over named files asked whether those files type-check, so a file no
		// project reads fails it before any check starts. Only this run can fail on the answer,
		// so only this run pays for it: building the programs costs seconds and gigabytes that
		// a pre-push run including lint, which has already linted the file, would spend on a
		// note. The pre-commit hook is `--staged --scope lint` and never reaches this.
		if (scopedMode && scope === 'types') {
			printHeader(step++, 'Type project coverage');
			const sources = ledger.typeSources();
			const configs = typeProjectConfigs(layout);
			const untyped = await filesOutsideTypeProjects(sources, configs);
			if (untyped.length > 0) {
				fail(
					`${untyped.length} named source file(s) are read by no type-checked TypeScript project: ` +
						untyped.map(formatPathForDiagnostic).join(', '),
					'  Type checks read only what their tsconfig includes and what those files import, so\n' +
						'  a green types run would not cover these. Include or import each file in one of\n' +
						`  ${configs.join(', ')},\n` +
						'  or leave it out of --scope types; a run that includes lint still checks it.\n' +
						'  A module that only a Svelte component imports is checked by svelte-check but not\n' +
						'  recognized here; verify it with the whole-project `bun scripts/static-checks.ts --scope types`.'
				);
			}
			console.log(`${sources.length} named source file(s) are read by a type-checked project`);
			console.log('\n');
		}

		// Type checking needs the built emails
		printHeader(step++, 'Build emails');
		await runCommand(...command(layout.tasks['build-emails']));
		ledger.ran('build-emails');
		console.log('\n');

		printHeader(step++, 'Type checking');
		{
			const files = ledger.filesFor('svelte-check');
			// TypeScript 7 (`@typescript/native`) checks the svelte2tsx output about twice as
			// fast. `typescript` stays 6 for tools that need its JS API (#726). Plain `--tsgo`
			// reports a missing shadow file for `files` entries in tsconfig.json, so it stays off.
			const ran =
				(!scopedMode || files.length > 0) &&
				(await runTypeCheck('svelte-check', files, {
					...process.env,
					NODE_OPTIONS: '--max-old-space-size=8192'
				}));
			if (!ran) {
				console.log('No TypeScript/Svelte files to check');
				ledger.ran('svelte-check', 0);
			} else {
				// svelte-check is tsconfig-driven: the routed files decide whether it runs, then it
				// type-checks the whole project.
				ledger.ran('svelte-check', 'project');
			}
		}
		console.log('\n');

		// create-saas-starter has a separate NodeNext project and also owns the shared
		// Windows process helper. App svelte-check deliberately excludes the package.
		printHeader(step++, 'create-saas-starter type checking');
		{
			const files = ledger.filesFor('cli-types');
			if (creatorState === 'absent') {
				console.log('Generated project has no creator package');
				ledger.skipped('cli-types', 'creator package removed by setup');
			} else if ((!scopedMode || files.length > 0) && (await runTypeCheck('cli-types', files))) {
				ledger.ran('cli-types', 'project');
			} else {
				console.log('No create-saas-starter TypeScript inputs to check');
				ledger.ran('cli-types', 0);
			}
		}
		console.log('\n');

		printHeader(step++, 'Agent skill type checking');
		{
			const files = ledger.filesFor('skill-types');
			if ((!scopedMode || files.length > 0) && (await runTypeCheck('skill-types', files))) {
				ledger.ran('skill-types', 'project');
			} else {
				console.log('No agent skill TypeScript files to check');
				ledger.ran('skill-types', 0);
			}
		}
		console.log('\n');

		printHeader(step++, 'Script type checking');
		{
			const files = ledger.filesFor('script-types');
			if ((!scopedMode || files.length > 0) && (await runTypeCheck('script-types', files))) {
				ledger.ran('script-types', 'project');
			} else {
				console.log('No script TypeScript files to check');
				ledger.ran('script-types', 0);
			}
		}
		console.log('\n');

		printHeader(step++, 'Convex type checking');
		{
			const files = ledger.filesFor('convex');
			if ((!scopedMode || files.length > 0) && (await runTypeCheck('convex', files))) {
				ledger.ran('convex', 'project');
			} else {
				console.log('No Convex files to check');
				ledger.ran('convex', 0);
			}
		}
		console.log('\n');

		// Validate through the public constructor without credentials or remote operations.
		printHeader(step, 'Autumn config');
		await runCommand(...command(layout.tasks['Autumn config']));
		ledger.ran('Autumn config');
		console.log('\n');
	}

	if (shouldRunLint) {
		printHeader(step, 'Knowledge placement');
		const policyScope =
			mode === 'staged'
				? ({ kind: 'staged' } as const)
				: mode === 'files'
					? ({ kind: 'files', files: ledger.filesFor('knowledge-placement') } as const)
					: ({ kind: 'full' } as const);
		const result = runKnowledgePolicy({
			root: REPO_ROOT,
			policy: knowledgePolicy,
			scope: policyScope
		});
		for (const policyFinding of result.findings) {
			const line = sanitizeTerminalField(formatPolicyFinding(policyFinding));
			console[policyFinding.severity === 'error' ? 'error' : 'warn'](`  ${line}`);
		}
		const errors = result.findings.filter((item) => item.severity === 'error').length;
		const warnings = result.findings.length - errors;
		const scopeNote = result.escalatedFromFiles ? ' (files scope escalated to full)' : '';
		console.log(
			`Scanned ${result.filesEvaluated} knowledge-bearing files${scopeNote}: ` +
				`${errors} error(s), ${warnings} warning(s)`
		);
		// Staged policy evaluation reads every knowledge candidate in the index so links resolve
		// against the final committed tree. That project-wide count cannot earn green for an
		// unrelated named input: a staged binary matched no lint route, while 1,164 Markdown
		// files made `consumedAnything()` return true. In scoped modes only the named knowledge
		// candidates count as consumed work; the broader scan remains visible in the log.
		ledger.ran(
			'knowledge-placement',
			scopedMode ? ledger.filesFor('knowledge-placement').length : result.filesEvaluated
		);
		if (errors > 0) process.exit(1);
		console.log('');
	}

	if (stagedIndexFingerprint) {
		if (
			!stagedFilesMatchWorktree(stagedIndexPaths, REPO_ROOT, stagedEnv) ||
			stagedRemovedPaths.some(removedPathOnDisk)
		) {
			fail('Checked worktree bytes changed while staged checks were running.');
		}
		if (activeGitIndexFingerprint(REPO_ROOT, stagedEnv) !== stagedIndexFingerprint) {
			fail('The active Git index changed while staged checks were running.');
		}
	}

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
