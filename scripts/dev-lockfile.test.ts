import { spawnSync } from 'node:child_process';
import {
	globSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { devRestartFiles } from '../apps/web/scripts/dev-restart-files';
import { testExecutable } from '../packages/tooling/src/test-executable';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const READER = path.join(ROOT, 'apps/web/scripts/dev-restart-files.ts');
const LAUNCHERS = [
	'apps/web/scripts/dev.ts',
	'apps/web/scripts/dev-test.ts',
	'apps/web/scripts/dev-convex-cloud.ts',
	'apps/web/scripts/dev-cloud.ts'
];
const ASSIGNMENT = 'DEV_RESTART_FILES=';

type Manifest = {
	workspaces?: string[] | { packages?: string[] };
	scripts?: Record<string, string>;
};

function readManifest(file: string): Manifest {
	return JSON.parse(readFileSync(file, 'utf8')) as Manifest;
}

function manifestsOf(root: string): string[] {
	const { workspaces } = readManifest(path.join(root, 'package.json'));
	const patterns = Array.isArray(workspaces) ? workspaces : (workspaces?.packages ?? []);
	return [
		'package.json',
		...patterns.flatMap((pattern) =>
			globSync(`${pattern}/package.json`, { cwd: root }).map((file) =>
				file.split(path.sep).join('/')
			)
		)
	];
}

const unquoted = (word: string) => (/^(["']).*\1$/s.test(word) ? word.slice(1, -1) : word);

function launcherScripts(root: string, launchers: readonly string[]) {
	const launcherFiles = new Set(launchers.map((file) => path.resolve(root, file)));
	return manifestsOf(root).flatMap((manifest) => {
		const directory = path.dirname(path.resolve(root, manifest));
		return Object.entries(readManifest(path.resolve(root, manifest)).scripts ?? {}).flatMap(
			([name, text]) => {
				const words = text.split(/\s+/);
				if (!words.some((word) => launcherFiles.has(path.resolve(directory, unquoted(word))))) {
					return [];
				}
				const assignment = words.find((word) => word.startsWith(ASSIGNMENT));
				const value = assignment && unquoted(assignment.slice(ASSIGNMENT.length));
				const entries = devRestartFiles({ DEV_RESTART_FILES: value }, directory);
				return [{ script: `${manifest} ${name}`, entries }];
			}
		);
	});
}

function scriptsWithoutLockfile(root: string, launchers: readonly string[]): string[] {
	const lockfile = path.join(root, 'bun.lock');
	return launcherScripts(root, launchers)
		.filter(({ entries }) => !entries.includes(lockfile))
		.map(({ script }) => script);
}

const directories: string[] = [];

afterEach(() => {
	for (const directory of directories.splice(0))
		rmSync(directory, { recursive: true, force: true });
});

function write(root: string, file: string, contents: string): void {
	mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
	writeFileSync(path.join(root, file), contents);
}

function json(value: unknown): string {
	return `${JSON.stringify(value, null, '\t')}\n`;
}

const report = (role: string) =>
	`import { writeFileSync } from 'node:fs';
import { devRestartFiles } from ${JSON.stringify(pathToFileURL(READER).href)};
writeFileSync(${JSON.stringify(`${role}.json`)}, JSON.stringify({
	cwd: process.cwd(),
	value: process.env.DEV_RESTART_FILES ?? null,
	files: devRestartFiles()
}));
`;

const launcher = `${report('launcher')}
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const runner = spawnSync(process.execPath, [fileURLToPath(new URL('./runner.ts', import.meta.url))], {
	stdio: 'inherit',
	env: { ...process.env }
});
process.exit(runner.status ?? 1);
`;

function addLauncher(root: string, directory: string): void {
	write(root, `${directory}/scripts/dev.ts`, launcher);
	write(root, `${directory}/scripts/runner.ts`, report('runner'));
}

function memberFixture(): string {
	const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'dev-lockfile-')));
	directories.push(root);
	write(root, 'bun.lock', '{}\n');
	write(
		root,
		'package.json',
		json({
			name: 'fixture',
			private: true,
			workspaces: ['apps/*'],
			scripts: { dev: 'bun run --filter web dev' }
		})
	);
	write(
		root,
		'apps/web/package.json',
		json({
			name: 'web',
			private: true,
			scripts: { dev: `${ASSIGNMENT}../../bun.lock bun scripts/dev.ts` }
		})
	);
	addLauncher(root, 'apps/web');
	return root;
}

function flatFixture(): string {
	const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'dev-lockfile-flat-')));
	directories.push(root);
	write(root, 'bun.lock', '{}\n');
	write(
		root,
		'package.json',
		json({
			name: 'fixture',
			private: true,
			scripts: { dev: `${ASSIGNMENT}bun.lock bun scripts/dev.ts` }
		})
	);
	addLauncher(root, '.');
	mkdirSync(path.join(root, 'sub'));
	return root;
}

function runDev(cwd: string): void {
	const env = { ...process.env };
	delete env.DEV_RESTART_FILES;
	const result = spawnSync(testExecutable('bun'), ['run', 'dev'], {
		cwd,
		env,
		encoding: 'utf8',
		timeout: 60_000
	});
	expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
}

function reported(directory: string, role: string) {
	return JSON.parse(readFileSync(path.join(directory, `${role}.json`), 'utf8')) as {
		cwd: string;
		value: string | null;
		files: string[];
	};
}

function expectLockfile(root: string, directory: string, value: string): void {
	for (const role of ['launcher', 'runner']) {
		const { cwd, value: seen, files } = reported(directory, role);
		expect({ role, cwd: realpathSync.native(cwd), value: seen }).toEqual({
			role,
			cwd: directory,
			value
		});
		expect(files.map((file) => realpathSync.native(file))).toEqual([path.join(root, 'bun.lock')]);
	}
}

describe('the lockfile in the dev commands', () => {
	it('is named in every script of the checkout that names a launcher file', () => {
		expect(launcherScripts(ROOT, LAUNCHERS).length).toBeGreaterThan(0);
		expect(scriptsWithoutLockfile(ROOT, LAUNCHERS)).toEqual([]);
	});

	it('holds a member script to the rule and passes a root alias through --filter', () => {
		const root = memberFixture();
		const launchers = ['apps/web/scripts/dev.ts'];
		expect(launcherScripts(root, launchers).map(({ script }) => script)).toEqual([
			'apps/web/package.json dev'
		]);
		expect(scriptsWithoutLockfile(root, launchers)).toEqual([]);

		write(
			root,
			'apps/web/package.json',
			json({ name: 'web', scripts: { dev: 'bun scripts/dev.ts' } })
		);
		expect(scriptsWithoutLockfile(root, launchers)).toEqual(['apps/web/package.json dev']);
	});

	it('counts a launcher operand in quotes as naming the launcher', () => {
		const root = flatFixture();
		write(
			root,
			'package.json',
			json({
				name: 'fixture',
				private: true,
				scripts: { double: 'bun "scripts/dev.ts"', single: "bun 'scripts/dev.ts'" }
			})
		);
		expect(scriptsWithoutLockfile(root, ['scripts/dev.ts'])).toEqual([
			'package.json double',
			'package.json single'
		]);
	});

	it('reads an assignment value in quotes without the quotes', () => {
		const root = flatFixture();
		const launchers = ['scripts/dev.ts'];
		write(
			root,
			'package.json',
			json({
				name: 'fixture',
				private: true,
				scripts: {
					dev: `${ASSIGNMENT}"bun.lock" bun scripts/dev.ts`,
					single: `${ASSIGNMENT}'bun.lock' bun scripts/dev.ts`
				}
			})
		);
		expect(launcherScripts(root, launchers).map(({ script }) => script)).toEqual([
			'package.json dev',
			'package.json single'
		]);
		expect(scriptsWithoutLockfile(root, launchers)).toEqual([]);
		runDev(root);
		expectLockfile(root, root, 'bun.lock');
	});

	it('reaches the launcher and its runner through a root alias and from the member', () => {
		const root = memberFixture();
		const member = path.join(root, 'apps/web');
		runDev(root);
		expectLockfile(root, member, '../../bun.lock');
		rmSync(path.join(member, 'launcher.json'));
		rmSync(path.join(member, 'runner.json'));
		runDev(member);
		expectLockfile(root, member, '../../bun.lock');
	});

	it('resolves from the root when a root script starts in a subdirectory', () => {
		const root = flatFixture();
		runDev(root);
		expectLockfile(root, root, 'bun.lock');
		rmSync(path.join(root, 'launcher.json'));
		rmSync(path.join(root, 'runner.json'));
		runDev(path.join(root, 'sub'));
		expectLockfile(root, root, 'bun.lock');
	});
});
