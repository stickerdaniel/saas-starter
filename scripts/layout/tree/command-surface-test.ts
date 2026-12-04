/** `scripts/command-surface.checkout.test.ts` of the generated tree, which reads the tree it lies in. */
export const COMMAND_SURFACE_TEST = `import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import {
	codeLines,
	commandProblems,
	runLines,
	toolProblems,
	type Manifest,
	type Surface
} from './command-surface.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const GUIDE =
	/^(?:docs\\/.*\\.md|README\\.md|(?:.*\\/)?AGENTS\\.md|\\.(?:agents|claude|codex)\\/.*\\.md|\\.cursor\\/.*\\.mdc?)$/;

const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
	.split('\\0')
	.filter((file) => file !== '' && existsSync(path.join(ROOT, file)));

const manifests: Manifest[] = tracked
	.filter((file) => /^(?:(?:apps|packages)\\/[^/]+\\/)?package\\.json$/.test(file))
	.map((file) => {
		const { name = '', scripts = {} } = JSON.parse(readFileSync(path.join(ROOT, file), 'utf8')) as {
			name?: string;
			scripts?: Record<string, string>;
		};
		return { directory: path.posix.dirname(file).replace(/^\\.$/, ''), name, scripts };
	});

const surface: Surface = {
	manifests,
	isFile: (relative) =>
		statSync(path.join(ROOT, relative), { throwIfNoEntry: false })?.isFile() ?? false,
	isDirectory: (relative) =>
		statSync(path.join(ROOT, relative), { throwIfNoEntry: false })?.isDirectory() ?? false
};

const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8');
const guides = tracked.filter((file) => GUIDE.test(file));

describe('the documented command surface', () => {
	it('reads the guides, skills and agent files', () => {
		expect(guides).toEqual(expect.arrayContaining(['README.md', 'AGENTS.md']));
	});

	it('names only scripts that the addressed manifest defines and files that exist where the command starts', () => {
		expect(guides.flatMap((file) => commandProblems(file, read(file), surface))).toEqual([]);
	});

	it('invokes no tool by its binary name outside a package.json script', () => {
		const workflows = tracked.filter((file) => /^\\.github\\/.*\\.ya?ml$/.test(file));
		const hooks = tracked.filter((file) => file.startsWith('.husky/') && !file.startsWith('.husky/_/'));
		expect([
			...guides.flatMap((file) => toolProblems(file, codeLines(read(file)))),
			...workflows.flatMap((file) => toolProblems(file, runLines(parseYaml(read(file))))),
			...hooks.flatMap((file) => toolProblems(file, read(file).split('\\n')))
		]).toEqual([]);
	});
});
`;
