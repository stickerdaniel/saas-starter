import { existsSync, lstatSync, readdirSync } from 'fs';
import { availableParallelism } from 'os';
import path from 'path';
import { getFileInfo } from 'prettier';
import {
	decodeUtf8,
	formatPathForDiagnostic,
	isMissingPathError,
	REPO_ROOT,
	toPosix
} from './paths';
import type { Owner } from '../../.agents/skills/upstream-sync/layout/v3';
import { argumentBatches, runCommand } from './process';
import { fail, isBrief, note, printHeader } from './report';
import type { CheckRun } from './run';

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
	// Leaves out the two lines about a clean run and keeps every warning and error.
	if (isBrief()) invocation.push('--log-level', 'warn');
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

/** `--scope format`: Prettier is the only check, so it answers for the whole run. */
export async function checkFormatScope<O extends Owner>(run: CheckRun<O>): Promise<void> {
	const { ledger } = run;
	printHeader(run.step, 'Code formatting');
	const files = ledger.filesFor('prettier');
	if (!run.scopedMode) {
		if (files.length === 0) {
			fail('Full-project format scope found no supported, nonignored files.');
		}
		await runFormatter('--check', run.atRoot.cwd);
		ledger.ran('prettier', files.length);
	} else if (files.length > 0) {
		await runFormatter('--check', run.atRoot.cwd, files);
		ledger.ran('prettier', files.length);
	} else {
		// Prettier would skip every named file, either because it has no parser for it or
		// because .prettierignore or .gitignore excludes it. Failing would make a caller that
		// passes a mixed file list unusable.
		console.log(
			`No formatter work: Prettier formats none of the ${ledger.named} named file(s) ` +
				'(unknown file type, symbolic link, or excluded by .prettierignore or .gitignore).'
		);
		ledger.ran('prettier', 0);
		ledger.noWork(`Prettier formats none of the ${ledger.named} named file(s)`);
	}
	console.log('\n');
}

/** The formatting step of the lint group: fix mode writes, assert mode checks. */
export async function checkFormatting<O extends Owner>(run: CheckRun<O>): Promise<void> {
	const { ledger } = run;
	printHeader(run.step++, 'Code formatting');
	const formatFlag = run.assertMode ? '--check' : '--write';
	const files = ledger.filesFor('prettier');
	if (!run.scopedMode) {
		await runFormatter(formatFlag, run.atRoot.cwd);
		ledger.ran('prettier', run.formattable.length);
	} else if (files.length > 0) {
		await runFormatter(formatFlag, run.atRoot.cwd, files);
		ledger.ran('prettier', files.length);
	} else {
		note('No files to format');
		ledger.ran('prettier', 0);
	}
	note('\n');
}
