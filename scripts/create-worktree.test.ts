import { spawnSync } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync
} from 'node:fs';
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

function publish(root: string, remote: string, branch: string): string {
	const bare = path.join(path.dirname(root), `${remote}.git`);
	git(root, 'init', '--quiet', '--bare', '--initial-branch=main', bare);
	git(root, 'remote', 'add', remote, bare);
	git(root, 'push', '--quiet', remote, 'main');
	const work = git(root, 'commit-tree', '-p', 'main', '-m', `Work on ${remote}`, 'main^{tree}');
	git(root, 'push', '--quiet', remote, `${work}:refs/heads/${branch}`);
	git(root, 'update-ref', '-d', `refs/remotes/${remote}/${branch}`);
	return work;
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

	it.each([
		{ remote: 'origin', flags: [] },
		{ remote: 'upstream', flags: ['--push-remote', 'upstream'] }
	])(
		'stands on the branch that only $remote has and tracks it',
		({ remote, flags }) => {
			const root = repository();
			if (remote !== 'origin') publish(root, 'origin', 'feat/shared');
			const work = publish(root, remote, 'feat/shared');

			expect(createWorktree(root, 'feat/shared', ...flags)).toMatchObject({ status: 0 });

			const worktree = path.join(`${root}.worktrees`, 'feat-shared');
			expect(git(worktree, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('feat/shared');
			expect(git(worktree, 'rev-parse', 'HEAD')).toBe(work);
			expect(git(worktree, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe(
				`${remote}/feat/shared`
			);
		},
		120_000
	);

	it('starts from main when the remote has deleted the branch', () => {
		const root = repository();
		publish(root, 'origin', 'feat/merged');
		git(root, 'fetch', '--quiet', 'origin');
		git(path.join(path.dirname(root), 'origin.git'), 'branch', '-D', 'feat/merged');

		expect(createWorktree(root, 'feat/merged')).toMatchObject({ status: 0 });

		const worktree = path.join(`${root}.worktrees`, 'feat-merged');
		expect(git(worktree, 'rev-parse', 'HEAD')).toBe(git(root, 'rev-parse', 'main'));
		expect(git(worktree, 'for-each-ref', '--format=%(upstream)', 'refs/heads/feat/merged')).toBe(
			''
		);
	}, 120_000);

	it('uses the last fetched state of the remote branch with --no-fetch', () => {
		const root = repository();
		const fetched = publish(root, 'origin', 'feat/shared');
		git(root, 'fetch', '--quiet', 'origin');
		const newer = git(root, 'commit-tree', '-p', fetched, '-m', 'Newer', 'main^{tree}');
		git(
			root,
			'push',
			'--quiet',
			path.join(path.dirname(root), 'origin.git'),
			`${newer}:refs/heads/feat/shared`
		);

		expect(createWorktree(root, 'feat/shared', '--no-fetch')).toMatchObject({ status: 0 });

		expect(git(path.join(`${root}.worktrees`, 'feat-shared'), 'rev-parse', 'HEAD')).toBe(fetched);
	}, 120_000);

	it('refuses a base for a branch that the remote has', () => {
		const root = repository();
		publish(root, 'origin', 'feat/shared');

		const result = createWorktree(root, 'feat/shared', '--base', 'main');

		expect(result.status).toBe(1);
		expect(result.stderr).toContain(
			'branch "origin/feat/shared" already exists, so --base has no effect'
		);
	}, 60_000);

	it('copies the local env files to the folders that read them', () => {
		const root = repository();
		const files = [
			'apps/web/.env.local',
			'apps/web/.env.convex.local',
			'packages/backend/.env.local'
		];
		for (const folder of ['apps/web', 'packages/backend']) {
			mkdirSync(path.join(root, folder), { recursive: true });
			writeFileSync(path.join(root, folder, 'package.json'), '{}\n');
		}
		git(root, 'add', '--all');
		git(root, 'commit', '--quiet', '--message=Packages');
		for (const file of files) writeFileSync(path.join(root, file), `FROM=${file}\n`);

		expect(createWorktree(root, 'feat/env', '--base', 'main')).toMatchObject({ status: 0 });

		const worktree = path.join(`${root}.worktrees`, 'feat-env');
		const copied = files
			.filter((file) => existsSync(path.join(worktree, file)))
			.map((file) => readFileSync(path.join(worktree, file), 'utf8'));
		expect(copied).toEqual(files.map((file) => `FROM=${file}\n`));
	}, 120_000);
});
