/**
 * Prunes merged worktrees and local branches after PRs land, and fast-forwards
 * the local trunk when that is safe.
 *
 * After `gh pr merge --squash --delete-branch`, the remote branch is gone but
 * the local branch and its worktree linger. A leftover branch also keeps its
 * Convex preview deployment alive, which eats deploy quota. This finds every
 * local branch whose upstream was deleted on the remote, confirms via a merged
 * GitHub PR (or git ancestry) that its content is in trunk, removes its
 * worktree, deletes the branch, prunes stale worktree metadata, and
 * fast-forwards the trunk in the main checkout when that checkout is clean and
 * has not diverged. A fast-forward that changes a lockfile installs its packages.
 *
 * Contribution branches are cleaned up too: `bun run worktree --push-remote <r>`
 * stamps `branch.<name>.pushRemote`, and branches carrying that marker are
 * confirmed against a merged PR on that remote (head SHA must equal the local
 * tip) instead of origin. Without such markers the cross-remote path is
 * skipped, so single-remote clones never run it.
 *
 * Usage:
 *   bun scripts/prune-worktrees.ts            # remove merged worktrees + branches, ff trunk
 *   bun scripts/prune-worktrees.ts --dry-run  # show what would be removed, change nothing
 *   bun scripts/prune-worktrees.ts --force    # also remove worktrees with uncommitted changes
 */

import { spawnSync } from 'child_process';
import { readFileSync } from 'fs';
import { join } from 'path';
import { parseArgs } from 'util';
import { bunPinRefusal } from './bun-pin';
import { required } from '../packages/tooling/src/required';

const colors = {
	reset: '\x1b[0m',
	bold: '\x1b[1m',
	green: '\x1b[32m',
	yellow: '\x1b[33m',
	red: '\x1b[31m'
};

function runCommand(
	command: string,
	args: string[],
	options?: { silent?: boolean }
): { success: boolean; stdout: string; stderr: string } {
	const result = spawnSync(command, args, { encoding: 'utf-8' });
	if (!options?.silent && result.status !== 0) {
		console.error(`${colors.red}Command failed: ${command} ${args.join(' ')}${colors.reset}`);
		if (result.stderr) console.error(result.stderr);
	}
	return {
		success: result.status === 0,
		stdout: result.stdout?.trim() ?? '',
		stderr: result.stderr?.trim() ?? ''
	};
}

export interface BranchInfo {
	name: string;
	/** `git`'s upstream track marker, e.g. '[gone]', '[behind 2]', '[ahead 1]', ''. */
	track: string;
	/** Explicit `branch.<name>.pushRemote` config value, '' when unset. */
	pushRemote?: string;
}

/**
 * Select local branches that are safe to delete: their upstream was deleted on
 * the remote ('[gone]' = the PR merged and `--delete-branch` removed it),
 * excluding the trunk and the currently checked-out branch. '[gone]' is the
 * reliable signal here because squash-merges do not register as `--merged`.
 */
export function selectGoneBranches(
	branches: BranchInfo[],
	opts: { trunk: string; currentBranch: string | null }
): string[] {
	return branches
		.filter((b) => b.track === '[gone]')
		.filter((b) => b.name !== opts.trunk && b.name !== opts.currentBranch)
		.map((b) => b.name);
}

/**
 * Branches created to contribute to another remote (e.g. a template repo added
 * as `upstream`). Only the explicit `branch.<name>.pushRemote` marker stamped by
 * `bun run worktree --push-remote <r>` puts a branch in this set. Branches
 * without it, including fresh worktree branches without tracking, are never
 * candidates. On a plain single-origin clone this returns [], and the
 * cross-remote probe is skipped.
 */
export function selectContributionBranches(
	branches: BranchInfo[],
	opts: { originRemote: string; trunk: string; currentBranch: string | null }
): string[] {
	return branches
		.filter((b) => b.pushRemote && b.pushRemote !== opts.originRemote)
		.filter((b) => b.name !== opts.trunk && b.name !== opts.currentBranch)
		.map((b) => b.name);
}

/**
 * The GitHub `owner/repo` slug of a remote URL, which pins `gh` to the right
 * repository with `--repo`: with several remotes configured, gh's own resolution
 * depends on ambient state like `gh repo set-default`. Returns null for
 * non-GitHub remotes, which callers treat as "cannot confirm".
 */
export function parseRemoteSlug(url: string): string | null {
	const trimmed = url.trim();
	const match =
		trimmed.match(/^https:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?\/?$/) ??
		trimmed.match(/^(?:ssh:\/\/)?git@github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?\/?$/);
	return match?.[1] ?? null;
}

/** True iff a merged PR's recorded head SHA byte-equals the local branch tip. */
export function matchMergedPrBySha(prs: Array<{ headRefOid?: string }>, localTip: string): boolean {
	return Boolean(localTip) && prs.some((pr) => pr.headRefOid === localTip);
}

/** Detached-HEAD worktrees have no `branch` line and are omitted. */
export function parseWorktreePorcelain(stdout: string): Map<string, string> {
	const map = new Map<string, string>();
	let currentPath: string | null = null;
	for (const rawLine of stdout.split('\n')) {
		const line = rawLine.trim();
		if (line.startsWith('worktree ')) {
			currentPath = line.slice('worktree '.length);
		} else if (line.startsWith('branch ') && currentPath) {
			const branch = line.slice('branch '.length).replace(/^refs\/heads\//, '');
			map.set(branch, currentPath);
		} else if (line === '') {
			currentPath = null;
		}
	}
	return map;
}

/** First line of git worktree list --porcelain is always the main worktree. */
function getRootWorktree(): string {
	const result = runCommand('git', ['worktree', 'list', '--porcelain'], { silent: true });
	if (!result.success || !result.stdout) {
		console.error(`${colors.red}Error: Not in a git repository${colors.reset}`);
		process.exit(1);
	}
	return required(result.stdout.split('\n')[0], 'first line of git worktree list')
		.trim()
		.replace(/^worktree /, '');
}

/** Falls back to "main" when the remote's HEAD names no branch. */
function getTrunk(remote = 'origin'): string {
	const result = runCommand('git', ['symbolic-ref', '--short', `refs/remotes/${remote}/HEAD`], {
		silent: true
	});
	return result.success && result.stdout.startsWith(`${remote}/`)
		? result.stdout.slice(remote.length + 1)
		: 'main';
}

/**
 * Reads every explicit `branch.<name>.pushRemote` key in one subprocess. Config,
 * not for-each-ref's `%(push:remotename)`, which also reflects an ambient
 * `remote.pushDefault` and would drag unrelated branches into the contribution
 * set.
 */
function getPushRemotes(): Map<string, string> {
	const result = runCommand('git', ['config', '--get-regexp', '^branch\\..*\\.pushremote$'], {
		silent: true
	});
	const map = new Map<string, string>();
	// git exits 1 when no key matches; that simply means no contribution branches.
	if (!result.success) return map;
	for (const line of result.stdout.split('\n')) {
		// Keys print with the variable name lowercased ("pushremote"); the branch
		// name keeps its case and may itself contain dots or slashes.
		const [, branch, remote] = line.match(/^branch\.(.+)\.pushremote\s+(\S+)$/i) ?? [];
		if (branch !== undefined && remote !== undefined) map.set(branch, remote);
	}
	return map;
}

export type MergeVerdict = 'merged' | 'not-merged' | 'unknown';

/**
 * Decides whether a [gone] branch is safe to delete, from the raw probe
 * results. '[gone]' alone only means the upstream was deleted on the remote,
 * which also happens when a PR is closed unmerged or a branch is deleted by
 * hand, so it is never sufficient on its own.
 *
 * git ancestry ranks first: a branch tip that is an ancestor of trunk has its
 * content in trunk, and deleting it cannot lose work, regardless of gh. It
 * catches real merges and rebases but never squash-merges (the squash commit is
 * not the branch tip). gh then covers squash-merges, but only when a merged PR's
 * recorded head SHA is exactly the local branch tip: a name-only match would
 * also delete commits added locally after the merged push. When neither can
 * confirm (offline, gh missing), the verdict is 'unknown' and the caller leaves
 * the branch alone.
 */
export function classifyMerge(input: {
	ghSucceeded: boolean;
	ghShaMatchedMergedPr: boolean;
	gitAncestor: boolean;
}): MergeVerdict {
	if (input.gitAncestor) return 'merged';
	if (input.ghSucceeded) return input.ghShaMatchedMergedPr ? 'merged' : 'not-merged';
	return 'unknown';
}

/**
 * Probes gh and git for whether a branch's content is merged on the given
 * remote. The gh probe is pinned to that remote's GitHub repo and requires the
 * merged PR's head SHA to byte-equal the local tip (see classifyMerge).
 *
 * Contribution branches accept only the SHA-matched merged PR, and the PR must
 * target the remote's trunk. Ancestry is no proof there: a fresh contribution
 * worktree with no commits of its own has tip == <remote>/<trunk>, and
 * `merge-base --is-ancestor X X` exits 0, so the ancestry shortcut would call
 * a just-created scaffold "merged" and delete it. The origin [gone] path keeps
 * ancestry because [gone] proves the branch was published and then deleted,
 * which a fresh scaffold never is.
 */
function confirmMerged(
	branch: string,
	opts: { remote: string; trunk: string; contribution?: boolean }
): MergeVerdict {
	const tip = runCommand('git', ['rev-parse', `refs/heads/${branch}`], { silent: true });
	const url = runCommand('git', ['remote', 'get-url', opts.remote], { silent: true });
	const slug = url.success ? parseRemoteSlug(url.stdout) : null;
	let ghSucceeded = false;
	let ghShaMatchedMergedPr = false;
	if (tip.success && slug) {
		const args = [
			'pr',
			'list',
			'--repo',
			slug,
			'--head',
			branch,
			'--state',
			'merged',
			'--json',
			'number,headRefOid',
			// A reused head branch name can have several merged PRs; the SHA gate
			// picks the right one out of the recent few.
			'--limit',
			'10'
		];
		if (opts.contribution) args.push('--base', opts.trunk);
		const pr = runCommand('gh', args, { silent: true });
		if (pr.success) {
			try {
				ghShaMatchedMergedPr = matchMergedPrBySha(JSON.parse(pr.stdout || '[]'), tip.stdout);
				ghSucceeded = true;
			} catch {
				// Unparseable gh output: treat as "gh could not answer", not as a no.
				ghSucceeded = false;
			}
		}
	}
	// exit 0 iff the branch tip is already an ancestor of <remote>/<trunk>.
	// Never consulted for contribution branches (see doc comment above).
	const ancestor = opts.contribution
		? { success: false }
		: runCommand(
				'git',
				['merge-base', '--is-ancestor', `refs/heads/${branch}`, `${opts.remote}/${opts.trunk}`],
				{ silent: true }
			);
	return classifyMerge({ ghSucceeded, ghShaMatchedMergedPr, gitAncestor: ancestor.success });
}

const LOCKFILES = {
	'bun.lock': ['install', '--frozen-lockfile'],
	'infra/bun.lock': ['install', '--frozen-lockfile', '--cwd', 'infra']
} as const;

/** The installs that bring `node_modules` from the lockfiles of `from` to those of `to`. */
function installsBetween(rootPath: string, from: string, to: string): string[][] {
	const changed = runCommand('git', [
		'-C',
		rootPath,
		'diff',
		'--no-relative',
		'--name-only',
		'--diff-filter=d',
		from,
		to,
		'--',
		...Object.keys(LOCKFILES)
	]).stdout.split('\n');
	return Object.entries(LOCKFILES)
		.filter(([lockfile]) => changed.includes(lockfile))
		.map(([, args]) => [...args]);
}

/**
 * Runs the installs in the main checkout. The first one that cannot run or fails ends them, and
 * the exit code and the printed commands say what is left to do.
 */
function installPackages(rootPath: string, installs: string[][]): void {
	const manifest: { packageManager?: unknown } = JSON.parse(
		readFileSync(join(rootPath, 'package.json'), 'utf8')
	);
	const refusal = bunPinRefusal(Bun.version, manifest.packageManager);
	if (refusal) console.error(`${colors.red}${refusal}${colors.reset}`);
	for (const [index, args] of installs.entries()) {
		if (!refusal) {
			console.log(`Lockfile changed, running bun ${args.join(' ')}...`);
			if (spawnSync('bun', args, { cwd: rootPath, stdio: 'inherit' }).status === 0) continue;
		}
		console.error(
			`${colors.red}node_modules is behind the lockfile. ${refusal ? 'Upgrade Bun, then run' : 'Run'} in ${rootPath}:${colors.reset}`
		);
		for (const left of installs.slice(index)) console.error(`  bun ${left.join(' ')}`);
		process.exitCode = 1;
		return;
	}
}

/**
 * Fast-forwards the trunk in the main checkout, best effort only. It never
 * resets, stashes, or forces: the main checkout often carries uncommitted work,
 * and `merge --ff-only` would abort on a dirty tree anyway, so that tree is
 * skipped and left untouched. New worktrees branch off origin/<trunk>, so a
 * lagging local trunk is only cosmetic.
 */
function fastForwardTrunk(rootPath: string, trunk: string, dryRun: boolean): void {
	const head = runCommand('git', ['-C', rootPath, 'rev-parse', '--abbrev-ref', 'HEAD'], {
		silent: true
	});
	if (head.stdout !== trunk) {
		console.log(
			`${colors.yellow}Skipping trunk fast-forward: "${head.stdout}" is checked out in the main worktree, not "${trunk}".${colors.reset}`
		);
		return;
	}
	const dirty = runCommand('git', ['-C', rootPath, 'status', '--porcelain'], { silent: true });
	if (dirty.stdout) {
		console.log(
			`${colors.yellow}Skipping trunk fast-forward: main checkout has uncommitted changes.${colors.reset}`
		);
		return;
	}
	const behind = runCommand(
		'git',
		['-C', rootPath, 'rev-list', '--count', `${trunk}..origin/${trunk}`],
		{ silent: true }
	);
	if (!behind.success || behind.stdout === '0') {
		console.log(`${colors.green}Local ${trunk} already up to date with origin.${colors.reset}`);
		return;
	}
	// origin is ahead. A local trunk that also has commits origin lacks has diverged,
	// and --ff-only cannot help, so it is skipped with a clear message instead of
	// letting the merge fail on a clean tree.
	const ahead = runCommand(
		'git',
		['-C', rootPath, 'rev-list', '--count', `origin/${trunk}..${trunk}`],
		{ silent: true }
	);
	if (ahead.success && ahead.stdout !== '0') {
		console.log(
			`${colors.yellow}Skipping trunk fast-forward: local ${trunk} diverged (${ahead.stdout} local commit(s), ${behind.stdout} on origin). Reconcile manually.${colors.reset}`
		);
		return;
	}
	const installs = installsBetween(rootPath, trunk, `origin/${trunk}`);
	if (dryRun) {
		console.log(`[dry-run] would fast-forward ${trunk} by ${behind.stdout} commit(s)`);
		for (const args of installs) console.log(`[dry-run] would run bun ${args.join(' ')}`);
		return;
	}
	const ff = runCommand('git', ['-C', rootPath, 'merge', '--ff-only', `origin/${trunk}`]);
	if (ff.success) {
		console.log(
			`${colors.green}Fast-forwarded ${trunk} by ${behind.stdout} commit(s).${colors.reset}`
		);
		if (installs.length > 0) installPackages(rootPath, installs);
	}
}

/**
 * Removes a confirmed-merged branch's worktree and deletes the branch, or prints
 * why it is kept. The origin [gone] path and the contribution path share the
 * deletion policy (dirty-tree skip, --force, dry-run, reflog anchor).
 */
function pruneBranch(
	branch: string,
	verdict: MergeVerdict,
	notMergedReason: string,
	worktrees: Map<string, string>,
	opts: { dryRun: boolean; force: boolean }
): void {
	if (verdict !== 'merged') {
		const reason =
			verdict === 'not-merged' ? notMergedReason : 'cannot confirm the merge (gh unavailable)';
		console.log(
			`${colors.yellow}  skip ${branch}: ${reason}. Delete manually with \`git branch -D ${branch}\` if intended.${colors.reset}`
		);
		return;
	}

	const path = worktrees.get(branch);
	if (path) {
		const dirty = runCommand('git', ['-C', path, 'status', '--porcelain'], { silent: true });
		if (dirty.stdout && !opts.force) {
			console.log(
				`${colors.yellow}  skip ${branch}: merged, but its worktree has uncommitted changes (use --force to discard).${colors.reset}`
			);
			console.log(`       ${path}`);
			return;
		}
		if (opts.dryRun) {
			console.log(`  [dry-run] would remove worktree ${path} and branch ${branch} (merged)`);
			return;
		}
		const removeArgs = ['worktree', 'remove', path];
		if (opts.force) removeArgs.push('--force');
		const removed = runCommand('git', removeArgs);
		if (!removed.success) {
			console.log(
				`${colors.yellow}  could not remove worktree ${path}; leaving branch ${branch} in place.${colors.reset}`
			);
			return;
		}
		console.log(`${colors.green}  removed worktree ${path}${colors.reset}`);
	}
	if (opts.dryRun) {
		if (!path) console.log(`  [dry-run] would delete branch ${branch} (merged)`);
		return;
	}
	const deleted = runCommand('git', ['branch', '-D', branch], { silent: true });
	if (deleted.success) {
		// git prints "Deleted branch X (was <sha>)"; the sha is surfaced as a reflog
		// anchor in case a deletion needs undoing.
		const wasSha = deleted.stdout.match(/\(was [0-9a-f]+\)/)?.[0] ?? '';
		console.log(`${colors.green}  deleted branch ${branch} ${wasSha}${colors.reset}`);
	} else {
		console.log(`${colors.yellow}  could not delete branch ${branch}${colors.reset}`);
	}
}

function main(): void {
	const { values } = parseArgs({
		args: Bun.argv.slice(2),
		options: {
			'dry-run': { type: 'boolean', default: false },
			force: { type: 'boolean', default: false },
			help: { type: 'boolean', short: 'h', default: false }
		},
		strict: true,
		allowPositionals: false
	});

	if (values.help) {
		console.log('Usage:');
		console.log(
			'  bun scripts/prune-worktrees.ts            Remove merged worktrees + branches, ff trunk'
		);
		console.log(
			'  bun scripts/prune-worktrees.ts --dry-run  Show what would be removed, change nothing'
		);
		console.log(
			'  bun scripts/prune-worktrees.ts --force    Discard uncommitted changes in a merged worktree too'
		);
		process.exit(0);
	}

	const dryRun = values['dry-run'] ?? false;
	const force = values.force ?? false;

	const rootPath = getRootWorktree();
	const trunk = getTrunk();

	console.log('');
	console.log('======================================================');
	console.log(`Pruning merged worktrees${dryRun ? ' (dry run)' : ''}`);
	console.log('======================================================');
	console.log('');

	// Refresh remote-tracking refs and drop the ones deleted on the remote, so
	// merged branches surface as [gone] below.
	console.log('Fetching origin (pruning deleted remote branches)...');
	const fetched = runCommand('git', ['fetch', 'origin', '--prune'], { silent: true });
	if (!fetched.success) {
		console.log(
			`${colors.yellow}Warning: git fetch failed; [gone] status may be stale. Deletion still requires a confirmed merge, so no unmerged work is at risk.${colors.reset}`
		);
	}

	const currentBranch =
		runCommand('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { silent: true }).stdout || null;

	const refList = runCommand(
		'git',
		['for-each-ref', '--format=%(refname:short)|%(upstream:track)', 'refs/heads/'],
		{ silent: true }
	);
	const pushRemotes = getPushRemotes();
	const branches: BranchInfo[] = refList.stdout
		.split('\n')
		.filter(Boolean)
		.map((line) => {
			const [refName, track = ''] = line.split('|');
			const name = required(refName, 'branch name in git for-each-ref output');
			return { name, track, pushRemote: pushRemotes.get(name) ?? '' };
		});

	const contribution = selectContributionBranches(branches, {
		originRemote: 'origin',
		trunk,
		currentBranch
	});
	const contributionSet = new Set(contribution);
	// A branch with an explicit non-origin pushRemote lives on that remote, so it is
	// probed there even if a stale origin tracking ref also reads [gone].
	const gone = selectGoneBranches(branches, { trunk, currentBranch }).filter(
		(b) => !contributionSet.has(b)
	);
	const worktrees = parseWorktreePorcelain(
		runCommand('git', ['worktree', 'list', '--porcelain'], { silent: true }).stdout
	);

	if (gone.length === 0) {
		console.log(`${colors.green}No local branches with a deleted remote to check.${colors.reset}`);
	} else {
		console.log(
			`Found ${gone.length} local branch(es) whose remote was deleted; verifying merge status:`
		);
		console.log('');
		for (const branch of gone) {
			// [gone] is only a prefilter. Deletion needs a confirmed merge: a closed-unmerged
			// PR or a hand-deleted remote is also [gone], and `branch -D` would lose
			// committed work unrecoverably.
			const verdict = confirmMerged(branch, { remote: 'origin', trunk });
			pruneBranch(
				branch,
				verdict,
				'remote deleted without a merged PR matching the local tip',
				worktrees,
				{
					dryRun,
					force
				}
			);
		}
	}

	if (contribution.length > 0) {
		console.log('');
		console.log(
			`Found ${contribution.length} contribution branch(es) with a non-origin push remote; verifying merge status:`
		);
		console.log('');
		for (const branch of contribution) {
			const remote = pushRemotes.get(branch);
			if (!remote) continue;
			const verdict = confirmMerged(branch, {
				remote,
				trunk: getTrunk(remote),
				contribution: true
			});
			pruneBranch(branch, verdict, `no merged PR on ${remote} matching the local tip`, worktrees, {
				dryRun,
				force
			});
		}
	}

	console.log('');
	// Clean up administrative files for worktrees whose directory is already gone.
	if (dryRun) {
		console.log('[dry-run] would run git worktree prune');
	} else {
		runCommand('git', ['worktree', 'prune']);
		console.log(`${colors.green}Pruned stale worktree metadata.${colors.reset}`);
	}

	console.log('');
	fastForwardTrunk(rootPath, trunk, dryRun);
	console.log('');
}

// Runs only when executed directly, so the pure helpers above can be unit-tested.
if (import.meta.main) {
	main();
}
