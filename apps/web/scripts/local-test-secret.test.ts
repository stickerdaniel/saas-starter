// @vitest-environment node
import { spawnSync } from 'node:child_process';
import {
	copyFileSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	realpathSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	computeLocalConvexStateId,
	TEST_STATE_SUFFIX
} from '@repo/backend/scripts/local-convex-env.ts';

const MODULE = path.join(import.meta.dirname, 'local-test-secret.ts');
const SCHEMA = path.resolve(import.meta.dirname, '../.env.schema');

const VITE_CHILD = `
	await import(${JSON.stringify(import.meta.resolve('@varlock/vite-integration'))});
	require('node:fs').writeFileSync('vite.out', process.env.AUTH_E2E_TEST_SECRET);`;

const projects: string[] = [];
afterEach(() => {
	for (const project of projects.splice(0)) rmSync(project, { recursive: true, force: true });
});

function project(): string {
	const directory = realpathSync(mkdtempSync(path.join(tmpdir(), 'local-test-secret-')));
	projects.push(directory);
	copyFileSync(SCHEMA, path.join(directory, '.env.schema'));
	return directory;
}

/** A command of the local test stack: its secret, and what it prints when it logs the secret. */
function run(cwd: string, shell: Record<string, string> = {}) {
	const { __VARLOCK_ENV: _blob, AUTH_E2E_TEST_SECRET: _own, ...env } = process.env;
	const source = `
		const { writeFileSync } = await import('node:fs');
		const { provideLocalTestSecret } = await import(${JSON.stringify(MODULE)});
		provideLocalTestSecret();
		const secret = process.env.AUTH_E2E_TEST_SECRET;
		writeFileSync('secret.out', secret);
		console.log('logged ' + secret);
		const { spawnSync } = await import('node:child_process');
		spawnSync('bun', ['-e', ${JSON.stringify(VITE_CHILD)}]);`;
	const child = spawnSync('bun', ['-e', source], {
		cwd,
		env: { ...env, ...shell, VARLOCK_ENV: 'test' },
		encoding: 'utf8',
		timeout: 30_000
	});
	expect(child.status, child.stderr).toBe(0);
	const read = (file: string) => readFileSync(path.join(cwd, file), 'utf8');
	return { secret: read('secret.out'), inVite: read('vite.out'), output: child.stdout };
}

describe('provideLocalTestSecret', { timeout: 60_000 }, () => {
	it('creates one secret per project and keeps it when the backend state is reset', () => {
		const first = project();
		const { secret } = run(first);
		expect(secret).toMatch(/^[0-9a-f]{64}$/);

		const state = computeLocalConvexStateId(first, TEST_STATE_SUFFIX);
		rmSync(path.join(first, '.convex', state), { recursive: true, force: true });
		expect(run(first).secret).toBe(secret);
		expect(run(project()).secret).not.toBe(secret);
	});

	it('reaches a Vite server that the command starts', () => {
		const { secret, inVite } = run(project());
		expect(inVite).toBe(secret);
	});

	it('keeps the generated secret out of the output', () => {
		const { secret, output } = run(project());
		expect(output).toContain('logged');
		expect(output).not.toContain(secret);
	});

	it('leaves a value from .env.test or the shell alone and creates none', () => {
		const directory = project();
		writeFileSync(path.join(directory, '.env.test'), 'AUTH_E2E_TEST_SECRET=from-file\n');
		expect(run(directory).secret).toBe('from-file');
		expect(run(directory, { AUTH_E2E_TEST_SECRET: 'from-shell' }).secret).toBe('from-shell');
		expect(readdirSync(directory)).not.toContain('.convex');
	});
});
