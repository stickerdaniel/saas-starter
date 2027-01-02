import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import packageJson from '../package.json' with { type: 'json' };

const root = path.resolve(import.meta.dirname, '..');
let project: string;

beforeEach(() => {
	project = mkdtempSync(path.join(tmpdir(), 'lint-workflows-'));
	mkdirSync(path.join(project, '.github/workflows'), { recursive: true });
	writeFileSync(
		path.join(project, 'package.json'),
		JSON.stringify({ scripts: { lint: packageJson.scripts['lint:workflows'] } })
	);
});

afterEach(() => rmSync(project, { recursive: true, force: true }));

function lintWorkflow(runner: string) {
	writeFileSync(
		path.join(project, '.github/workflows/checks.yml'),
		`on: push\njobs:\n  check:\n    runs-on: ${runner}\n    steps:\n      - run: echo ok\n`
	);
	return spawnSync('bun', ['run', 'lint'], {
		cwd: project,
		encoding: 'utf8',
		env: {
			...process.env,
			PATH: [path.join(root, 'node_modules/.bin'), process.env.PATH].join(path.delimiter)
		}
	});
}

describe('the workflow lint in a project without Git', () => {
	it('accepts a valid workflow', () => {
		const result = lintWorkflow('ubuntu-latest');
		expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
	});

	it('names the error in an invalid workflow', () => {
		const result = lintWorkflow('no-such-runner');
		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain('no-such-runner');
	});
});
