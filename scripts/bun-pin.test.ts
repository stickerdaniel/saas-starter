import { spawnSync } from 'child_process';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync
} from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { createCheckerTree } from './__fixtures__/static-checks/compat-harness';
import { bunPinRefusal } from './bun-pin';
import { sanitizedGitEnv } from '../packages/tooling/src/git-context';
import { testExecutable } from '../packages/tooling/src/test-executable';

const ROOT = path.resolve(import.meta.dirname, '..');
const BUN = testExecutable('bun');
const RUNNING = spawnSync(BUN, ['--version'], { encoding: 'utf8' }).stdout.trim();
const NEWER_PIN = `bun@${Number(RUNNING.split('.')[0]) + 1}.0.0`;
const OLDER_PIN = 'bun@0.1.0';

describe('bunPinRefusal', () => {
	it.each([
		['1.4.3', 'bun@1.4.5'],
		['1.4.4', 'bun@1.4.5'],
		['1.3.99', 'bun@1.4.0'],
		['0.9.9', 'bun@1.0.0'],
		['1.4.9', 'bun@1.4.10'],
		['1.4.4-debug', 'bun@1.4.5'],
		['1.4.3', 'bun@1.4.5+sha512.abc'],
		['unknown', 'bun@1.4.5']
	])('refuses Bun %s under the pin %s and names both versions', (found, pin) => {
		const refusal = bunPinRefusal(found, pin);
		expect(refusal).toContain(`Bun ${found} runs here`);
		expect(refusal).toContain(`pins Bun ${pin.slice('bun@'.length).split('+')[0]}`);
	});

	it.each([
		['1.4.5', 'bun@1.4.5'],
		['1.4.6', 'bun@1.4.5'],
		['1.5.0', 'bun@1.4.5'],
		['2.0.0', 'bun@1.4.5'],
		['1.4.10', 'bun@1.4.9'],
		['1.10.0', 'bun@1.9.5'],
		['1.4.5-debug', 'bun@1.4.5'],
		['1.4.5', 'bun@1.4.5+sha512.abc']
	])('runs Bun %s under the pin %s', (found, pin) => {
		expect(bunPinRefusal(found, pin)).toBeUndefined();
	});

	it.each([undefined, 'pnpm@9.0.0', 'bun@latest', 42])(
		'runs without a Bun release pin (%s)',
		(packageManager) => {
			expect(bunPinRefusal('1.0.0', packageManager)).toBeUndefined();
		}
	);
});

const MANIFEST: Record<string, unknown> = JSON.parse(
	readFileSync(path.join(ROOT, 'package.json'), 'utf8')
);

function withManifest(repository: string, packageManager: string): void {
	const manifest = path.join(repository, 'package.json');
	rmSync(manifest, { force: true });
	writeFileSync(manifest, JSON.stringify({ ...MANIFEST, packageManager }));
}

function run(repository: string, args: string[], env: NodeJS.ProcessEnv = {}) {
	const result = spawnSync(BUN, args, {
		cwd: repository,
		env: { ...sanitizedGitEnv(), NO_COLOR: '1', ...env },
		encoding: 'utf8',
		timeout: 90_000
	});
	return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

/** A `bun` first on PATH that records its directory and arguments in place of a run. */
function recordingBun(directory: string) {
	const bin = path.join(directory, 'bin');
	const record = path.join(directory, 'bun-calls');
	mkdirSync(bin);
	writeFileSync(
		path.join(bin, 'bun'),
		'#!/bin/sh\nprintf \'%s\\n\' "$(pwd -P): $*" >> "$BUN_CALLS"\n',
		{ mode: 0o755 }
	);
	return {
		env: { PATH: `${bin}${path.delimiter}${process.env.PATH}`, BUN_CALLS: record },
		calls: () => (existsSync(record) ? readFileSync(record, 'utf8').trim().split('\n') : [])
	};
}

function git(repository: string, ...args: string[]): void {
	const result = spawnSync(
		'git',
		[
			'-c',
			'user.name=Probe',
			'-c',
			'user.email=probe@example.com',
			'-c',
			'commit.gpgsign=false',
			'-c',
			'core.hooksPath=/dev/null',
			...args
		],
		{ cwd: repository, env: sanitizedGitEnv(), encoding: 'utf8' }
	);
	expect(result.status, `git ${args.join(' ')}: ${result.stderr}`).toBe(0);
}

describe('entries', () => {
	it('static checks stop before reading arguments under a newer pin and run under an older one', () => {
		const tree = createCheckerTree();
		const args = [path.join(tree.repository, 'scripts', 'static-checks.ts'), '--scope', 'none'];
		try {
			withManifest(tree.repository, NEWER_PIN);
			const refused = run(tree.repository, args);
			expect(refused.status, refused.output).toBe(1);
			expect(refused.output).toContain(`Bun ${RUNNING} runs here`);
			expect(refused.output).toContain(`pins Bun ${NEWER_PIN.slice('bun@'.length)}`);
			expect(refused.output).toContain('"bun install --frozen-lockfile"');
			expect(refused.output).not.toContain('Invalid --scope value');

			withManifest(tree.repository, OLDER_PIN);
			const ran = run(tree.repository, args);
			expect(ran.output).not.toContain('runs here');
			expect(ran.output).toContain('Invalid --scope value');
		} finally {
			rmSync(tree.directory, { recursive: true, force: true });
		}
	}, 120_000);

	it('worktree setup refuses under a newer pin before its install step', () => {
		const directory = mkdtempSync(path.join(tmpdir(), 'bun-pin-worktree-'));
		const script = path.join(ROOT, 'scripts', 'create-worktree.ts');
		try {
			git(directory, 'init', '--quiet');
			withManifest(directory, NEWER_PIN);
			const refused = run(directory, [script, '--setup-only']);
			expect(refused.status, refused.output).toBe(1);
			expect(refused.output).toContain(`Bun ${RUNNING} runs here`);
			expect(refused.output).toContain(`pins Bun ${NEWER_PIN.slice('bun@'.length)}`);
			expect(refused.output).toContain('"bun run worktree:setup"');
			expect(refused.output).not.toContain('Installing dependencies');
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	}, 120_000);

	it.skipIf(process.platform === 'win32')(
		'worktree setup starts no install after a refusal and one in its directory under an older pin',
		() => {
			const directory = mkdtempSync(path.join(tmpdir(), 'bun-pin-worktree-'));
			const script = path.join(ROOT, 'scripts', 'create-worktree.ts');
			const repository = path.join(directory, 'repo');
			const bun = recordingBun(directory);
			try {
				git(directory, 'init', '--quiet', repository);

				withManifest(repository, NEWER_PIN);
				const refused = run(repository, [script, '--setup-only'], bun.env);
				expect(refused.status, refused.output).toBe(1);
				expect(bun.calls()).toEqual([]);

				withManifest(repository, OLDER_PIN);
				const ran = run(repository, [script, '--setup-only'], bun.env);
				expect(ran.status, ran.output).toBe(0);
				expect(ran.output).not.toContain('runs here');
				expect(bun.calls()).toEqual([`${realpathSync(repository)}: install --frozen-lockfile`]);
			} finally {
				rmSync(directory, { recursive: true, force: true });
			}
		},
		120_000
	);

	it.skipIf(process.platform === 'win32')(
		'a new worktree is held to the pin of its own base, not to the pin of the checkout',
		() => {
			const directory = mkdtempSync(path.join(tmpdir(), 'bun-pin-worktree-'));
			const script = path.join(ROOT, 'scripts', 'create-worktree.ts');
			const repository = path.join(directory, 'repo');
			const bun = recordingBun(directory);
			try {
				git(directory, 'init', '--quiet', '--initial-branch=older', repository);
				withManifest(repository, OLDER_PIN);
				git(repository, 'add', 'package.json');
				git(repository, 'commit', '--quiet', '-m', 'older pin');
				git(repository, 'checkout', '--quiet', '-b', 'newer');
				withManifest(repository, NEWER_PIN);
				git(repository, 'commit', '--quiet', '-am', 'newer pin');
				git(repository, 'checkout', '--quiet', 'older');

				const refused = run(
					repository,
					[script, 'from-newer', '--base', 'newer', '--no-fetch'],
					bun.env
				);
				expect(refused.status, refused.output).toBe(1);
				expect(refused.output).toContain(`pins Bun ${NEWER_PIN.slice('bun@'.length)}`);
				expect(refused.output).toContain(
					`"bun run worktree:setup" in ${realpathSync(`${repository}.worktrees/from-newer`)}`
				);
				expect(bun.calls()).toEqual([]);

				git(repository, 'checkout', '--quiet', 'newer');
				const ran = run(
					repository,
					[script, 'from-older', '--base', 'older', '--no-fetch'],
					bun.env
				);
				expect(ran.status, ran.output).toBe(0);
				expect(ran.output).not.toContain('runs here');
				expect(bun.calls()).toEqual([
					`${realpathSync(`${repository}.worktrees/from-older`)}: install --frozen-lockfile`
				]);
			} finally {
				rmSync(directory, { recursive: true, force: true });
			}
		},
		120_000
	);
});
