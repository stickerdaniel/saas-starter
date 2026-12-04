import { spawnSync } from 'node:child_process';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { testExecutable } from '../packages/tooling/src/test-executable';

const ROOT = path.resolve(import.meta.dirname, '..');
const BUN = testExecutable('bun');
const PLANTED = 'BUN_DOTENV_LOADER_PLANTED';
const CREATOR = 'packages/create-saas-starter';
const INHERITED_LOADER_INPUTS = [PLANTED, 'BUN_OPTIONS'];

function bunfigDirectories(root: string): string[] {
	const { workspaces = [] }: { workspaces?: string[] } = JSON.parse(
		readFileSync(path.join(root, 'package.json'), 'utf8')
	);
	const members = workspaces.flatMap((pattern) =>
		pattern.endsWith('/*')
			? readdirSync(path.join(root, pattern.slice(0, -2)))
					.map((name) => `${pattern.slice(0, -1)}${name}`)
					.filter((member) => existsSync(path.join(root, member, 'package.json')))
			: [pattern]
	);
	return [
		...new Set(['.', ...members, ...(existsSync(path.join(root, CREATOR)) ? [CREATOR] : [])])
	];
}

const directories = bunfigDirectories(ROOT);

const scratches: string[] = [];

afterEach(() => {
	for (const scratch of scratches.splice(0)) rmSync(scratch, { recursive: true, force: true });
});

function plantedValue(cwd: string, flags: string[]): unknown {
	const env = { ...process.env };
	for (const name of INHERITED_LOADER_INPUTS) delete env[name];
	const result = spawnSync(
		BUN,
		[...flags, '-e', `console.log(JSON.stringify(process.env.${PLANTED} ?? null))`],
		{ cwd, env, encoding: 'utf8' }
	);
	expect(result.stderr).toBe('');
	expect(result.status).toBe(0);
	return JSON.parse(result.stdout);
}

describe("Bun's default dotenv loader", () => {
	it('checks each member below a directory pattern that has a manifest, and the creator once', () => {
		const checkout = (workspaces: string[], files: string[]) => {
			const root = mkdtempSync(path.join(tmpdir(), 'bun-dotenv-loader-root-'));
			scratches.push(root);
			writeFileSync(path.join(root, 'package.json'), JSON.stringify({ workspaces }));
			for (const file of files) {
				mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
				writeFileSync(path.join(root, file), '{}');
			}
			return root;
		};

		expect(
			bunfigDirectories(
				checkout(
					['apps/*', 'packages/*', 'tools/lint'],
					['apps/web/package.json', 'apps/notes/README.md', `${CREATOR}/package.json`]
				)
			)
		).toEqual(['.', 'apps/web', CREATOR, 'tools/lint']);
		expect(bunfigDirectories(checkout(['tools/lint'], [`${CREATOR}/README.md`]))).toEqual([
			'.',
			'tools/lint',
			CREATOR
		]);
	});

	it.each(directories)('stays off under the bunfig.toml of %s', (directory) => {
		const config = path.join(ROOT, directory, 'bunfig.toml');
		expect(existsSync(config), `${directory} has no bunfig.toml`).toBe(true);
		const scratch = mkdtempSync(path.join(tmpdir(), 'bun-dotenv-loader-'));
		scratches.push(scratch);
		copyFileSync(config, path.join(scratch, 'bunfig.toml'));
		writeFileSync(path.join(scratch, '.env'), `${PLANTED}=planted\n`);

		expect(plantedValue(scratch, ['--env-file=.env'])).toBe('planted');
		expect(plantedValue(scratch, [])).toBeNull();
	});
});
