import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testExecutable } from './test-executable';

const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
const SETTINGS = pathToFileURL(join(PACKAGE_ROOT, 'src/vitest-settings.ts')).href;
let project: string;

beforeAll(() => {
	project = realpathSync(mkdtempSync(join(tmpdir(), 'vitest-settings-')));
	symlinkSync(join(PACKAGE_ROOT, 'node_modules'), join(project, 'node_modules'), 'junction');
	writeFileSync(
		join(project, 'vitest.config.ts'),
		`import { sharedTestSettings } from ${JSON.stringify(SETTINGS)};\nexport default { test: sharedTestSettings };\n`
	);
	writeFileSync(
		join(project, 'log.test.ts'),
		"import { it } from 'vitest';\nit('logs', () => console.log('value under test'));\n"
	);
});

afterAll(() => rmSync(project, { recursive: true, force: true }));

const vitest = (...args: string[]) =>
	spawnSync(testExecutable('bun'), ['x', 'vitest', '--run', ...args], {
		cwd: project,
		env: { ...process.env, AI_AGENT: 'test-agent', GITHUB_ACTIONS: '' },
		encoding: 'utf8'
	});

function runInAgentShell(...args: string[]): string {
	const result = vitest(...args);
	expect(result.status, result.stderr).toBe(0);
	return result.stdout;
}

describe('console output of a green test in a coding agent shell', () => {
	it.each([[['log.test.ts']], [['-t', 'logs']]])('is printed for %j', (args) => {
		expect(runInAgentShell(...args)).toContain('value under test');
	});

	it.each([[[]], [['log.test.ts', '--silent']]])('stays hidden for %j', (args) => {
		expect(runInAgentShell(...args)).not.toContain('value under test');
	});
});

describe('a run whose filter matches no test file', () => {
	it('fails', () => {
		const result = vitest('misspelled.test.ts');
		expect(result.status, result.stdout).toBe(1);
		expect(result.stderr).toContain('No test files found');
	});

	it('passes with --passWithNoTests', () => {
		expect(vitest('misspelled.test.ts', '--passWithNoTests').status).toBe(0);
	});
});
