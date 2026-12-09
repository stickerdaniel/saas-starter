import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'fs';
import path from 'path';
import type { parseCli } from './cli';
import {
	assertSafePaths,
	decodeUtf8,
	formatPathForDiagnostic,
	isNeverWalked,
	REPO_ROOT,
	repositoryPaths,
	toPosix
} from './paths';
import { prettierTraversalPaths } from './prettier';
import { fail } from './report';

/** Git arguments whose `-z` records `--files-from -` reads; the newline diagnostic names them. */
export const FILES_FROM_GIT_PRODUCER = [
	'diff',
	'--no-relative',
	'--name-only',
	'--diff-filter=d',
	'-z'
] as const;

function assertPathArgument(arg: string, origin: string): void {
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
		assertPathArgument(arg, origin);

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

/**
 * The files a run over named files checks: its positionals, or the `--files-from` list.
 * Caller-typed paths resolve against the invocation cwd, list records against the
 * repository root, and every returned path is repository-relative.
 */
export function namedInputs({
	rawPositionals,
	filesFrom,
	scope
}: ReturnType<typeof parseCli>): string[] {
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
	return resolveInputs(
		raw,
		filesFrom !== undefined ? `--files-from ${filesFrom}` : 'arguments',
		baseDirectory,
		scope === 'format'
			? (directory) => prettierTraversalPaths(directory, false, REPO_ROOT)
			: repositoryPaths,
		scope !== 'format'
	);
}
