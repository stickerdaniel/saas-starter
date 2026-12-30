import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { sanitizedGitEnv } from '../packages/tooling/src/git-context';

const SCRIPT = path.join(import.meta.dirname, 'create-worktree.ts');
const SECRET = /^AUTH_E2E_TEST_SECRET=[0-9a-f]{64}\n$/;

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

const envTest = (root: string) => readFileSync(path.join(root, '.env.test'), 'utf8');

describe('worktree:setup', () => {
	it('creates .env.test with a random secret and keeps it on the next run', () => {
		const first = repository();
		const second = repository();
		for (const root of [first, second]) {
			expect(createWorktree(root, '--setup-only')).toMatchObject({ status: 0 });
			expect(envTest(root)).toMatch(SECRET);
		}
		const created = envTest(first);
		expect(envTest(second)).not.toBe(created);

		expect(createWorktree(first, '--setup-only')).toMatchObject({ status: 0 });
		expect(envTest(first)).toBe(created);
	}, 120_000);

	it('keeps the .env.test of a worktree when the main checkout has another one', () => {
		const root = repository();
		const worktree = `${root}-side`;
		git(root, 'worktree', 'add', '--quiet', worktree, '-b', 'side');
		writeFileSync(path.join(root, '.env.test'), 'AUTH_E2E_TEST_SECRET=main\n');
		writeFileSync(path.join(worktree, '.env.test'), 'AUTH_E2E_TEST_SECRET=side\n');

		expect(createWorktree(worktree, '--setup-only')).toMatchObject({ status: 0 });
		expect(envTest(worktree)).toBe('AUTH_E2E_TEST_SECRET=side\n');
	}, 120_000);
});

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
