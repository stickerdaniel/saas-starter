import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isolatedGitEnv } from '../packages/tooling/src/git-context';
import { readWorkflow } from './deploy-workflows';
import manifest from '../package.json';
import renovate from '../renovate.json';
import { interpolate, type ExpressionValue } from './github-expression';
import releases from './secret-scan.releases.json';

const ROOT = resolve(import.meta.dirname, '..');
const COPIED = [
	'.husky/_/pre-commit',
	'scripts/secret-scan.ts',
	'scripts/secret-scan.releases.json',
	'scripts/secret-scan.toml',
	'scripts/install-hooks.ts'
];
const LETTERS_AND_DIGITS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const env = {
	...isolatedGitEnv(),
	HUSKY: undefined,
	GIT_AUTHOR_NAME: 'test',
	GIT_AUTHOR_EMAIL: 'test@localhost',
	GIT_COMMITTER_NAME: 'test',
	GIT_COMMITTER_EMAIL: 'test@localhost'
};

let directory: string;
let clone: string;

function run(cwd: string, command: string, args: readonly string[], extra: NodeJS.ProcessEnv = {}) {
	const result = spawnSync(command, args, { cwd, encoding: 'utf8', env: { ...env, ...extra } });
	const { status, stdout, stderr } = result;
	return { status, stdout, output: `${stdout}${stderr}` };
}

function git(cwd: string, ...args: string[]): string {
	const { status, stdout, output } = run(cwd, 'git', args);
	if (status !== 0) throw new Error(`git ${args.join(' ')} exited with ${status}: ${output}`);
	return stdout.trim();
}

function random(length: number, alphabet = LETTERS_AND_DIGITS): string {
	const bytes = crypto.getRandomValues(new Uint8Array(length));
	return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join('');
}

const credential = () => ['gh', 'p_', random(36)].join('');

function stage(cwd: string, file: string, text: string): void {
	writeFileSync(join(cwd, file), text);
	git(cwd, 'add', '--all');
}

function commitUnchecked(cwd: string, file: string, text: string): string {
	stage(cwd, file, text);
	git(cwd, 'commit', '--quiet', '--no-verify', '--message', file);
	return git(cwd, 'rev-parse', 'HEAD');
}

beforeEach(() => {
	directory = realpathSync(mkdtempSync(join(tmpdir(), 'secret-scan-')));
	clone = join(directory, 'clone');
	for (const file of COPIED) {
		mkdirSync(dirname(join(clone, file)), { recursive: true });
		copyFileSync(join(ROOT, file), join(clone, file));
	}
	git(clone, 'init', '--quiet', '--initial-branch=main');
	commitUnchecked(clone, 'first.txt', 'first\n');
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

describe('the first commit of a project', () => {
	let project: string;

	beforeEach(() => {
		project = join(directory, 'project');
		for (const file of COPIED) {
			mkdirSync(dirname(join(project, file)), { recursive: true });
			copyFileSync(join(ROOT, file), join(project, file));
		}
		git(project, 'init', '--quiet', '--initial-branch=main');
		expect(run(project, 'bun', ['scripts/install-hooks.ts']).status).toBe(0);
	});

	it('is refused for a credential in any staged file', () => {
		const files = ['.first.ts', 'middle.ts', 'z-last.ts'];
		for (const file of files) stage(project, file, `export const token = '${credential()}';\n`);
		const commit = run(project, 'git', ['commit', '--message', 'first']);
		expect(commit.status, commit.output).not.toBe(0);
		for (const file of files) expect(commit.output).toContain(file);
		expect(run(project, 'git', ['rev-parse', '--verify', '--quiet', 'HEAD']).status).toBe(1);
	});

	it('passes without a credential and without a Git error', () => {
		stage(project, 'index.ts', 'export const ready = true;\n');
		const commit = run(project, 'git', ['commit', '--message', 'first']);
		expect(commit.status, commit.output).toBe(0);
		expect(commit.output).not.toContain('fatal');
	});
});

describe('a commit in a second worktree without packages', () => {
	let worktree: string;

	const install = {
		'this branch': () => expect(run(clone, 'bun', ['scripts/install-hooks.ts']).status).toBe(0),
		'an older branch, whose husky 9 writes this value': () =>
			git(clone, 'config', 'core.hooksPath', '.husky/_')
	};

	beforeEach(() => {
		worktree = join(directory, 'second');
		git(clone, 'worktree', 'add', '--quiet', worktree, '-b', 'feature');
	});

	it.each(Object.entries(install))(
		'is refused with a credential after the install of %s',
		(_, set) => {
			set();
			const before = git(worktree, 'rev-parse', 'HEAD');
			const secret = credential();
			stage(worktree, 'config.ts', `export const token = '${secret}';\n`);
			const commit = run(worktree, 'git', ['commit', '--message', 'add']);
			expect(commit.status, commit.output).not.toBe(0);
			expect(commit.output).toContain('config.ts');
			expect(commit.output).toContain('github-pat');
			expect(commit.output).not.toContain(secret);
			expect(git(worktree, 'rev-parse', 'HEAD')).toBe(before);
		}
	);

	it.each([
		['Convex production deploy key', 'convex-key', () => `prod:happy-otter-123|${random(60)}`],
		['Convex development deploy key', 'convex-key', () => `dev:happy-otter-123|${random(60)}`],
		['Convex preview deploy key', 'convex-key', () => `preview:team:app|${random(60)}`],
		['Convex project deploy key', 'convex-key', () => `project:team:app|${random(60)}`],
		[
			'Convex self-hosted admin key',
			'convex-key',
			() => `convex-self-hosted|01${random(64, '0123456789abcdef')}`
		],
		['Autumn live key', 'autumn-secret-key', () => `am_sk_live_${random(42)}`],
		['Autumn test key', 'autumn-secret-key', () => `am_sk_test_${random(42)}`],
		['Microsoft Entra client secret', 'entra-client-secret', () => `~${random(2)}8Q~${random(34)}`]
	])('is refused with a bare %s', (_, rule, key) => {
		install['this branch']();
		const secret = key();
		stage(worktree, 'connect.ts', `connect('${secret}');\n`);
		const commit = run(worktree, 'git', ['commit', '--message', 'add']);
		expect(commit.status, commit.output).not.toBe(0);
		expect(commit.output).toContain(rule);
		expect(commit.output).not.toContain(secret);
	});

	it('passes without a credential and names the command that brings the lint back', () => {
		install['this branch']();
		stage(worktree, 'config.ts', 'export const token = process.env.TOKEN;\n');
		const commit = run(worktree, 'git', ['commit', '--message', 'add']);
		expect(commit.status, commit.output).toBe(0);
		expect(commit.output).toContain('bun install');
		expect(git(worktree, 'log', '-1', '--format=%s')).toBe('add');
	});

	it('is refused when Git settings and attributes would hide the added line', () => {
		install['this branch']();
		git(clone, 'config', 'color.ui', 'always');
		writeFileSync(join(worktree, '.gitattributes'), '*.txt binary\n');
		stage(worktree, 'notes.txt', `${credential()}\n`);
		const commit = run(worktree, 'git', ['commit', '--message', 'add']);
		expect(commit.status, commit.output).not.toBe(0);
		expect(commit.output).toContain('github-pat');
	});

	it.each([
		['passes', 'with a credential only the merged branch has', () => 'export const value = 3;\n'],
		[
			'is refused',
			'with a credential in the resolved conflict',
			() => `export const value = '${credential()}';\n`
		]
	])('%s as a merge %s', (verdict, _, resolution) => {
		install['this branch']();
		commitUnchecked(clone, 'merged.ts', `export const token = '${credential()}';\n`);
		commitUnchecked(clone, 'config.ts', 'export const value = 1;\n');
		commitUnchecked(worktree, 'config.ts', 'export const value = 2;\n');
		expect(run(worktree, 'git', ['merge', 'main']).status).not.toBe(0);
		stage(worktree, 'config.ts', resolution());
		const commit = run(worktree, 'git', ['commit', '--no-edit']);
		expect(commit.status === 0, commit.output).toBe(verdict === 'passes');
	});

	it('passes with a value whose fingerprint a human listed, and with no other', () => {
		install['this branch']();
		const listed = credential();
		const fingerprint = createHash('sha256').update(listed).digest('hex');
		writeFileSync(join(worktree, '.betterleaksignore'), `${fingerprint}\n`);
		stage(worktree, 'config.ts', `export const token = '${listed}';\n`);
		const commit = run(worktree, 'git', ['commit', '--message', 'listed']);
		expect(commit.status, commit.output).toBe(0);
		stage(worktree, 'config.ts', `export const token = '${credential()}';\n`);
		expect(run(worktree, 'git', ['commit', '--message', 'other']).status).not.toBe(0);
	});

	it('is refused when the scanner is missing and cannot be downloaded', () => {
		install['this branch']();
		stage(worktree, 'config.ts', 'export const token = process.env.TOKEN;\n');
		const offline = {
			HOME: directory,
			USERPROFILE: directory,
			HTTPS_PROXY: 'http://127.0.0.1:9',
			https_proxy: 'http://127.0.0.1:9'
		};
		const commit = run(worktree, 'git', ['commit', '--message', 'add'], offline);
		expect(commit.status, commit.output).not.toBe(0);
		expect(commit.output).toContain('Could not download');
	});

	it('is refused when the downloaded archive has other bytes', () => {
		const preload = join(directory, 'tampered.ts');
		writeFileSync(preload, `globalThis.fetch = (async () => new Response('other')) as never;\n`);
		const scan = run(
			worktree,
			'bun',
			['--preload', preload, 'scripts/secret-scan.ts', '--staged'],
			{
				HOME: directory,
				USERPROFILE: directory
			}
		);
		expect(scan.status, scan.output).toBe(1);
		expect(scan.output).toContain('SHA-256');
	});
});

it.each(['dev', 'prepare'])(
	'refuses a credential in a project whose repository is younger than its install, after bun run %s',
	(script) => {
		const { predev, prepare } = manifest.scripts;
		writeFileSync(
			join(clone, 'package.json'),
			JSON.stringify({ scripts: { predev, prepare, dev: 'echo started' } })
		);
		const started = run(clone, 'bun', ['run', script]);
		expect(started.status, started.output).toBe(0);
		stage(clone, 'config.ts', `export const token = '${credential()}';\n`);
		const commit = run(clone, 'git', ['commit', '--message', 'add']);
		expect(commit.status, commit.output).not.toBe(0);
		expect(commit.output).toContain('github-pat');
	}
);

describe.skipIf(process.platform === 'win32')('the Secret Scan job', () => {
	const steps = readWorkflow(ROOT, '.github/workflows/secret-scan.yml').jobs.scan?.steps ?? [];
	const step = steps.find(({ run: command }) => command);

	function job(github: Record<string, ExpressionValue>) {
		const variables = Object.fromEntries(
			Object.entries(step?.env ?? {}).map(([name, value]) => [
				name,
				String(interpolate(value, { github }))
			])
		);
		const script = join(directory, 'step.sh');
		writeFileSync(script, step?.run ?? 'exit 99');
		return run(clone, 'bash', ['-e', script], variables);
	}

	function pullRequest(commits: () => void) {
		git(clone, 'checkout', '--quiet', '-b', 'pull');
		commits();
		git(clone, 'checkout', '--quiet', 'main');
		commitUnchecked(clone, 'later.txt', 'later\n');
		git(clone, 'checkout', '--quiet', '--detach');
		git(clone, 'merge', '--quiet', '--no-ff', '--message', 'merge', 'pull');
		return job({
			event_name: 'pull_request',
			event: { before: null },
			sha: git(clone, 'rev-parse', 'HEAD')
		});
	}

	const push = (before: string) =>
		job({ event_name: 'push', event: { before }, sha: git(clone, 'rev-parse', 'HEAD') });

	it('fails for a credential that a later commit of the pull request removed', () => {
		const secret = credential();
		const { status, output } = pullRequest(() => {
			commitUnchecked(clone, 'config.ts', `export const token = '${secret}';\n`);
			commitUnchecked(clone, 'config.ts', 'export const token = process.env.TOKEN;\n');
		});
		expect(status, output).toBe(1);
		expect(output).toContain('github-pat');
		expect(output).not.toContain(secret);
	});

	it('fails for a credential that only a merge commit adds', () => {
		const { status, output } = pullRequest(() => {
			commitUnchecked(clone, 'config.ts', 'export const token = 1;\n');
			git(clone, 'checkout', '--quiet', '-b', 'side', 'HEAD^');
			commitUnchecked(clone, 'config.ts', 'export const token = 2;\n');
			git(clone, 'checkout', '--quiet', 'pull');
			expect(run(clone, 'git', ['merge', '--quiet', 'side']).status).not.toBe(0);
			commitUnchecked(clone, 'config.ts', `export const token = '${credential()}';\n`);
		});
		expect(status, output).toBe(1);
		expect(output).toContain('github-pat');
	});

	it('fails for a credential in the message of a commit whose changes have another', () => {
		const secret = credential();
		const { status, output } = pullRequest(() => {
			commitUnchecked(clone, 'config.ts', `export const token = '${credential()}';\n`);
			git(clone, 'commit', '--quiet', '--no-verify', '--amend', '--message', `use ${secret}`);
			commitUnchecked(clone, 'more.ts', 'export const more = 1;\n');
		});
		expect(status, output).toBe(1);
		expect(output).toContain('github-pat');
		expect(output).toContain('in the commit messages');
		expect(output).not.toContain(secret);
	});

	it('passes for a pull request without a credential', () => {
		const { status, output } = pullRequest(() => {
			commitUnchecked(clone, 'config.ts', 'export const token = process.env.TOKEN;\n');
		});
		expect(status, output).toBe(0);
	});

	it('reads every commit of a push, and the whole history when the earlier commit is unknown', () => {
		commitUnchecked(clone, 'config.ts', `export const token = '${credential()}';\n`);
		const removed = commitUnchecked(clone, 'config.ts', 'export const token = 1;\n');
		commitUnchecked(clone, 'more.ts', 'export const more = 1;\n');
		expect(push(git(clone, 'rev-list', '--max-parents=0', 'HEAD')).status).toBe(1);
		expect(push('0'.repeat(40)).status).toBe(1);
		expect(push(removed).status).toBe(0);
	});

	it('fails when there is no commit to scan', () => {
		const { status, output } = push(git(clone, 'rev-parse', 'HEAD'));
		expect(status, output).toBe(1);
		expect(output).toContain('no commit to scan');
	});
});

it('lets Renovate update the version and checksum of every platform', () => {
	const manager = renovate.customManagers.find(
		(entry) => entry.depNameTemplate === 'betterleaks/betterleaks'
	);
	const pins = readFileSync(join(ROOT, 'scripts/secret-scan.releases.json'), 'utf8').matchAll(
		new RegExp(manager?.matchStrings[0] ?? '$^', 'g')
	);
	expect(Array.from(pins, ({ groups }) => groups)).toEqual(
		Object.values(releases).map(({ tag, sha256 }) => ({ currentValue: tag, currentDigest: sha256 }))
	);
});
