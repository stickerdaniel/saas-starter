import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { sanitizedGitEnv } from '../packages/tooling/src/git-context';

const SCRIPT = path.join(import.meta.dirname, 'create-worktree.ts');

const fixtures: string[] = [];
afterEach(() => {
	for (const fixture of fixtures.splice(0)) rmSync(fixture, { recursive: true, force: true });
});

function git(root: string, ...args: string[]): string {
	const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
	const quiet = ['-c', 'commit.gpgsign=false', '-c', 'maintenance.auto=false'];
	const result = spawnSync('git', [...identity, ...quiet, ...args], {
		cwd: root,
		env: sanitizedGitEnv(),
		encoding: 'utf8'
	});
	if (result.status !== 0) throw new Error(result.stderr);
	return result.stdout.trim();
}

function repository(): string {
	const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'create-worktree-')));
	fixtures.push(parent);
	const root = path.join(parent, 'repo');
	mkdirSync(root);
	writeFileSync(path.join(root, 'package.json'), '{"name":"fixture"}\n');
	git(root, 'init', '--quiet', '--initial-branch=main');
	git(root, 'add', '--all');
	git(root, 'commit', '--quiet', '--message=Start');
	return root;
}

function createWorktree(root: string, ...args: string[]) {
	return spawnSync('bun', [SCRIPT, ...args], {
		cwd: root,
		env: sanitizedGitEnv(),
		encoding: 'utf8',
		timeout: 60_000
	});
}

describe('worktree <branch>', () => {
	it('checks out a branch that exists locally at its own commit', () => {
		const root = repository();
		git(root, 'switch', '--quiet', '--create', 'feat/known');
		git(root, 'commit', '--quiet', '--allow-empty', '--message=Work');
		const work = git(root, 'rev-parse', 'HEAD');
		git(root, 'switch', '--quiet', 'main');

		expect(createWorktree(root, 'feat/known')).toMatchObject({ status: 0 });

		const worktree = path.join(`${root}.worktrees`, 'feat-known');
		expect(git(worktree, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('feat/known');
		expect(git(worktree, 'rev-parse', 'HEAD')).toBe(work);
	}, 120_000);

	it('refuses a base for a branch that exists locally', () => {
		const root = repository();
		git(root, 'branch', 'feat/known');

		const result = createWorktree(root, 'feat/known', '--base', 'main');

		expect(result.status).toBe(1);
		expect(result.stderr).toContain('branch "feat/known" already exists, so --base has no effect');
	}, 60_000);
});
