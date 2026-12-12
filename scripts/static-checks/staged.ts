import { lstatSync, readdirSync } from 'fs';
import path from 'path';
import {
	activeGitIndexFingerprint,
	getStagedChanges,
	getStagedFiles,
	stagedFilesMatchWorktree,
	stagedFilesWithContentAttributes,
	stagedGitEnv
} from '../../packages/tooling/src/git-context';
import { resolveInputs } from './inputs';
import { assertSafePaths, isMissingPathError, REPO_ROOT } from './paths';
import { fail } from './report';

/**
 * Whether a path the index removed is still in the worktree under that exact name. A lookup
 * alone is not enough: on a case-insensitive filesystem the old spelling of a case-only rename,
 * of the file or of a parent directory, resolves to the new path. Each directory listing holds
 * the stored name, which also keeps a recreated hard link to a surviving file visible where an
 * inode comparison would hide it. A directory at the removed path, or a file or symlink in place
 * of one of its parent directories, holds none of the removed bytes once the final index tracks that
 * replacement; an unstaged replacement still counts, because checks would read files the
 * commit omits. Windows reports a path below a file as ENOENT rather than ENOTDIR, so both
 * codes look for the replaced parent.
 */
function removedPathOnDisk(file: string, indexPaths: ReadonlySet<string>): boolean {
	const parts = file.split('/');
	let parent = REPO_ROOT;
	for (const [depth, part] of parts.slice(0, -1).entries()) {
		if (!readdirSync(parent).includes(part)) break;
		parent = path.join(parent, part);
		const parentStats = lstatSync(parent);
		if (parentStats.isSymbolicLink()) return !indexPaths.has(parts.slice(0, depth + 1).join('/'));
		if (!parentStats.isDirectory()) break;
	}
	let stats;
	try {
		stats = lstatSync(path.join(REPO_ROOT, file));
	} catch (error) {
		if (!isMissingPathError(error) && (error as NodeJS.ErrnoException).code !== 'ENOTDIR') {
			throw error;
		}
		const replacedParent = parts
			.slice(1)
			.map((_, depth) => parts.slice(0, depth + 1).join('/'))
			.find(
				(ancestor) =>
					lstatSync(path.join(REPO_ROOT, ancestor), { throwIfNoEntry: false })?.isDirectory() ===
					false
			);
		return replacedParent !== undefined && !indexPaths.has(replacedParent);
	}
	if (stats.isDirectory()) {
		return ![...indexPaths].some((indexed) => indexed.startsWith(`${file}/`));
	}
	let directory = REPO_ROOT;
	for (const part of parts) {
		if (!readdirSync(directory).includes(part)) return false;
		directory = path.join(directory, part);
	}
	return true;
}

function anyRemovedPathOnDisk(removed: readonly string[], indexed: readonly string[]): boolean {
	const indexPaths = new Set(indexed);
	return removed.some((file) => removedPathOnDisk(file, indexPaths));
}

/** The staged change a `--staged` run checks, and the index state it started from. */
export interface StagedChange {
	/** Repository-relative inputs, resolved from the index paths. */
	readonly inputs: string[];
	/** The exact paths Git recorded; resolveInputs realpaths symlinks, comparisons must not. */
	readonly indexPaths: string[];
	/** Paths the change removed from the final index: deletions and rename sources. */
	readonly removedPaths: string[];
	readonly deletionOnly: boolean;
	readonly fingerprint: string;
	readonly env: NodeJS.ProcessEnv;
}

/** Reads the staged change, and refuses one whose bytes the checks could not see. */
export function readStagedChange(): StagedChange {
	const env = stagedGitEnv(REPO_ROOT);
	const fingerprint = activeGitIndexFingerprint(REPO_ROOT, env);
	const stagedChanges = getStagedChanges(REPO_ROOT, env);
	if (stagedChanges.length === 0) {
		console.log('No staged files to check');
		process.exit(0);
	}
	const deletionOnly = stagedChanges.every((change) => change.status === 'D');
	const stagedDeletedPaths = stagedChanges
		.filter((change) => change.status === 'D')
		.map((change) => change.path);
	const stagedRenamedFromPaths = stagedChanges
		.filter((change) => change.status === 'R')
		.map((change) => change.previousPath!);
	const removedPaths = [...stagedDeletedPaths, ...stagedRenamedFromPaths];
	const indexPaths = getStagedFiles(REPO_ROOT, env);
	assertSafePaths([...indexPaths, ...removedPaths]);
	const transformed = stagedFilesWithContentAttributes(indexPaths, REPO_ROOT, env);
	if (transformed.length > 0) {
		fail(
			'Git content transformations are unsupported in staged checks.',
			'  Disable filter, ident and working-tree-encoding for checked paths,\n' +
				'  then stage the intended bytes and retry so checks see the committed content.'
		);
	}
	const inputs = indexPaths.length > 0 ? resolveInputs(indexPaths, 'the git index', REPO_ROOT) : [];
	if (
		anyRemovedPathOnDisk(removedPaths, indexPaths) ||
		!stagedFilesMatchWorktree(indexPaths, REPO_ROOT, env)
	) {
		fail(
			'Staged file contents differ from the worktree.',
			'  Run the checks in fix mode, review the result, stage the intended bytes,\n' +
				'  and retry the commit.'
		);
	}
	return { inputs, indexPaths, removedPaths, deletionOnly, fingerprint, env };
}

/** A staged run ends by proving the checked bytes are still the staged bytes. */
export function assertStagedChangeUnchanged(staged: StagedChange): void {
	if (
		!stagedFilesMatchWorktree(staged.indexPaths, REPO_ROOT, staged.env) ||
		anyRemovedPathOnDisk(staged.removedPaths, staged.indexPaths)
	) {
		fail('Checked worktree bytes changed while staged checks were running.');
	}
	if (activeGitIndexFingerprint(REPO_ROOT, staged.env) !== staged.fingerprint) {
		fail('The active Git index changed while staged checks were running.');
	}
}
