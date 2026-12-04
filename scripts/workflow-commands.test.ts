import { describe, expect, it } from 'vitest';
import {
	rootCollects,
	startsTests,
	testRun,
	wholeFiles,
	workspaceOf
} from './workflow-commands.ts';

describe('testRun', () => {
	it('reads a root run without a workspace and a member run with its --cwd', () => {
		expect(testRun('bun run test:root scripts/a.test.ts scripts/b.test.ts')).toEqual({
			workspace: '',
			script: 'test:root',
			files: ['scripts/a.test.ts', 'scripts/b.test.ts'],
			named: false
		});
		expect(
			testRun('bun run --cwd packages/create-saas-starter test:files test/process.test.ts')
		).toEqual({
			workspace: 'packages/create-saas-starter',
			script: 'test:files',
			files: ['test/process.test.ts'],
			named: false
		});
	});

	it('drops a trailing test name from the files and marks the run as named', () => {
		const run = testRun("bun run --cwd apps/web test:files src/a.test.ts -t 'one case'");

		expect(run).toMatchObject({ files: ['src/a.test.ts'], named: true });
		expect(wholeFiles(run!)).toEqual([]);
	});

	it('reads no run from a direct Vitest start or a script outside test:', () => {
		expect(testRun('bun vitest --config vitest.tooling.config.ts --run scripts/a.test.ts')).toBe(
			undefined
		);
		expect(testRun('bun run build scripts/a.ts')).toBe(undefined);
	});
});

describe('wholeFiles', () => {
	it('joins each file to its workspace', () => {
		expect(
			wholeFiles({
				workspace: 'apps/web',
				script: 'test:files',
				files: ['src/a.test.ts'],
				named: false
			})
		).toEqual(['apps/web/src/a.test.ts']);
		expect(
			wholeFiles({ workspace: '', script: 'test:root', files: ['scripts/a.test.ts'], named: false })
		).toEqual(['scripts/a.test.ts']);
	});
});

describe('startsTests', () => {
	it('takes a test script run and a direct Vitest start, and leaves other lines', () => {
		expect(startsTests('bun run test:root scripts/a.test.ts')).toBe(true);
		expect(startsTests('bun vitest --run scripts/a.test.ts')).toBe(true);
		expect(startsTests('bun install --frozen-lockfile')).toBe(false);
	});
});

describe('workspaceOf', () => {
	const workspaces = ['', 'apps/web', 'packages/backend', 'packages/backend/inner'];

	it('takes the longest workspace directory that prefixes the test', () => {
		expect(workspaceOf(workspaces, 'packages/backend/inner/a.test.ts')).toBe(
			'packages/backend/inner'
		);
		expect(workspaceOf(workspaces, 'packages/backend/a.test.ts')).toBe('packages/backend');
	});

	it('falls back to the root for a test in no member and for a name that only shares a prefix', () => {
		expect(workspaceOf(workspaces, 'scripts/a.test.ts')).toBe('');
		expect(workspaceOf(workspaces, 'apps/website/a.test.ts')).toBe('');
	});
});

describe('rootCollects', () => {
	it('collects a file an include glob matches and no exclude glob matches', () => {
		const test = { include: ['scripts/**/*.test.ts'], exclude: ['scripts/layout/**'] };

		expect(rootCollects(test, 'scripts/a.test.ts')).toBe(true);
		expect(rootCollects(test, 'scripts/layout/a.test.ts')).toBe(false);
		expect(rootCollects(test, 'src/a.test.ts')).toBe(false);
	});

	it('uses the Vitest default include when the config names none', () => {
		expect(rootCollects(undefined, 'scripts/a.test.ts')).toBe(true);
		expect(rootCollects({}, 'scripts/a.ts')).toBe(false);
	});
});
