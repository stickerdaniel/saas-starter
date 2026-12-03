export const COMMAND_SURFACE_TEST =
	String.raw`import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

const ROOT = path.resolve(import.meta.dirname, '..');
const GUIDE =
	/^(?:docs\/.*\.md|README\.md|(?:.*\/)?AGENTS\.md|\.(?:agents|claude|codex)\/.*\.md|\.cursor\/.*\.mdc?)$/;
const TOOLS = new Set(['eslint', 'oxlint', 'prettier', 'vitest', 'svelte-check', 'tsc', 'knip', 'turbo', 'nx']);
const RUN = /\bbun run((?: --(?:cwd|filter) \S+)*) ([\w:.-]*\w)(?![\w./-])/g;
const DIRECT = /\bbun (?!run\b)((?:\.\.?\/)?[\w@-][\w./@-]*\.(?:ts|js|mjs|cjs))(?![\w./-])/g;
const ROOT_DIRECTORY_ROW = /^\|\s*Root directory\s*\|\s*` +
	'`' +
	String.raw`?([\w./-]+)` +
	'`' +
	String.raw`?\s*\|/m;

interface Manifest {
	readonly directory: string;
	readonly name: string;
	readonly scripts: Readonly<Record<string, string>>;
}

const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
	.split('\0')
	.filter((file) => file !== '' && existsSync(path.join(ROOT, file)));

const manifests: Manifest[] = tracked
	.filter((file) => /^(?:(?:apps|packages)\/[^/]+\/)?package\.json$/.test(file))
	.map((file) => {
		const { name = '', scripts = {} } = JSON.parse(readFileSync(path.join(ROOT, file), 'utf8')) as {
			name?: string;
			scripts?: Record<string, string>;
		};
		return { directory: path.posix.dirname(file).replace(/^\.$/, ''), name, scripts };
	});

const isFile = (relative: string) =>
	statSync(path.join(ROOT, relative), { throwIfNoEntry: false })?.isFile() ?? false;

interface Problem {
	readonly where: string;
	readonly problem: string;
}

function lineBases(text: string): string[] {
	const tableBase = ROOT_DIRECTORY_ROW.exec(text)?.[1] ?? '';
	let fenced = false;
	let blockBase = '';
	return text.split('\n').map((line) => {
		if (/^\s*` +
	'```' +
	String.raw`/.test(line)) {
			fenced = !fenced;
			blockBase = '';
			return '';
		}
		const cd = fenced ? /^\s*(?:\$\s*)?cd ([\w./-]+)\s*(?:$|&&)/.exec(line) : null;
		if (cd) {
			const next = path.posix.normalize(path.posix.join(blockBase, cd[1]!)).replace(/^\.$/, '');
			blockBase = statSync(path.join(ROOT, next), { throwIfNoEntry: false })?.isDirectory() ? next : '';
		}
		if (fenced) return blockBase;
		return line.startsWith('|') ? tableBase : '';
	});
}

function addressed(base: string, flags: string): Manifest | undefined | 'many' {
	let directory = base;
	for (const [, flag, value] of flags.matchAll(/--(cwd|filter) (\S+)/g)) {
		const target = value!.replace(/^['"]|['"]$/g, '');
		if (target.includes('*')) return 'many';
		if (flag === 'cwd') directory = path.posix.normalize(path.posix.join(directory, target));
		else return manifests.find((manifest) => manifest.name === target);
	}
	return manifests.find((manifest) => manifest.directory === directory.replace(/^\.$/, ''));
}

function commandProblems(file: string, text: string): Problem[] {
	const bases = lineBases(text);
	return text.split('\n').flatMap((line, index) => {
		const base = bases[index] ?? '';
		const where = file + ':' + (index + 1);
		const problems: Problem[] = [];
		for (const [, flags = '', script] of line.matchAll(RUN)) {
			const manifest = addressed(base, flags);
			if (manifest === 'many' || manifest?.scripts[script!] !== undefined) continue;
			const owners = manifests.filter((candidate) => candidate.scripts[script!] !== undefined);
			problems.push({
				where,
				problem:
					'bun run ' +
					script +
					' names no script of ' +
					(manifest?.directory || base || 'the root') +
					(owners.length
						? '; rewrite to ' +
							owners.map((owner) => 'bun run --filter ' + owner.name + ' ' + script).join(' or ')
						: '')
			});
		}
		for (const [, target] of line.matchAll(DIRECT)) {
			const relative = path.posix.normalize(path.posix.join(base, target!));
			if (isFile(relative)) continue;
			const moved = manifests
				.map((manifest) => path.posix.join(manifest.directory, target!))
				.filter((candidate) => candidate !== relative && isFile(candidate));
			problems.push({
				where,
				problem:
					'bun ' +
					target +
					' names no file from ' +
					(base || 'the root') +
					(moved.length ? '; rewrite to bun ' + moved.join(' or bun ') : '')
			});
		}
		return problems;
	});
}

function commandsOf(line: string): string[] {
	return line
		.replace(/(^|\s)#.*$/, '')
		.split(/&&|\|\||;|\|/)
		.map((command) => command.trim().replace(/^\$\s+/, ''))
		.filter((command) => command !== '');
}

function invokedTool(command: string): string | undefined {
	const words = command.split(/\s+/).filter((word) => !/^[A-Z_][A-Z0-9_]*=/.test(word));
	const start = ['bunx', 'npx'].includes(words[0] ?? '')
		? 1
		: words[0] === 'bun' && words[1] === 'x'
			? 2
			: words[0] === 'bun' && words[1] !== 'run'
				? 1
				: 0;
	const tool = words[start];
	return tool !== undefined && TOOLS.has(tool) ? tool : undefined;
}

function toolProblems(file: string, lines: readonly string[]): Problem[] {
	return lines.flatMap((line, index) =>
		commandsOf(line).flatMap((command) => {
			const tool = invokedTool(command);
			return tool
				? [{ where: file + ':' + (index + 1), problem: command + ' invokes ' + tool + ' by its binary name' }]
				: [];
		})
	);
}

function codeLines(text: string): string[] {
	let fenced = false;
	return text.split('\n').map((line) => {
		if (/^\s*` +
	'```' +
	String.raw`/.test(line)) {
			fenced = !fenced;
			return '';
		}
		return fenced ? line : '';
	});
}

function runLines(value: unknown): string[] {
	if (Array.isArray(value)) return value.flatMap(runLines);
	if (typeof value !== 'object' || value === null) return [];
	return Object.entries(value).flatMap(([key, entry]) =>
		key === 'run' && typeof entry === 'string' ? entry.split('\n') : runLines(entry)
	);
}

const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8');
const guides = tracked.filter((file) => GUIDE.test(file));

describe('the documented command surface', () => {
	it('reads the guides, skills and agent files', () => {
		expect(guides).toEqual(expect.arrayContaining(['README.md', 'AGENTS.md']));
	});

	it('names only scripts that the addressed manifest defines and files that exist where the command starts', () => {
		expect(guides.flatMap((file) => commandProblems(file, read(file)))).toEqual([]);
	});

	it('invokes no tool by its binary name outside a package.json script', () => {
		const workflows = tracked.filter((file) => /^\.github\/.*\.ya?ml$/.test(file));
		const hooks = tracked.filter((file) => file.startsWith('.husky/') && !file.startsWith('.husky/_/'));
		expect([
			...guides.flatMap((file) => toolProblems(file, codeLines(read(file)))),
			...workflows.flatMap((file) => toolProblems(file, runLines(parseYaml(read(file))))),
			...hooks.flatMap((file) => toolProblems(file, read(file).split('\n')))
		]).toEqual([]);
	});
});

describe('the command surface controls', () => {
	it('fails a stranded flat path and names the rewrite', () => {
		expect(commandProblems('guide.md', '` +
	'```' +
	String.raw`sh\nbun scripts/deploy.ts\n` +
	'```' +
	String.raw`')).toEqual([
			{ where: 'guide.md:2', problem: 'bun scripts/deploy.ts names no file from the root; rewrite to bun apps/web/scripts/deploy.ts' }
		]);
	});

	it('accepts a moved path, a cd line and a Root directory row', () => {
		expect(commandProblems('guide.md', 'Run ` +
	'`' +
	String.raw`bun apps/web/scripts/deploy.ts` +
	'`' +
	String.raw`.')).toEqual([]);
		expect(commandProblems('guide.md', '` +
	'```' +
	String.raw`sh\ncd apps/web\nbun scripts/deploy.ts\nbun run build\n` +
	'```' +
	String.raw`')).toEqual([]);
		expect(commandProblems('guide.md', '` +
	'```' +
	String.raw`sh\ncd apps/web && bun scripts/deploy.ts\nbun run build\n` +
	'```' +
	String.raw`')).toEqual([]);
		expect(
			commandProblems('guide.md', '| Root directory | ` +
	'`' +
	String.raw`apps/web` +
	'`' +
	String.raw` |\n| Build command | ` +
	'`' +
	String.raw`bun scripts/deploy.ts` +
	'`' +
	String.raw` |')
		).toEqual([]);
	});

	it('fails a script that only a workspace defines and names its owner form', () => {
		expect(commandProblems('guide.md', 'Run ` +
	'`' +
	String.raw`bun run build:emails` +
	'`' +
	String.raw`.')).toEqual([
			{
				where: 'guide.md:1',
				problem: 'bun run build:emails names no script of the root; rewrite to bun run --filter @repo/emails build:emails'
			}
		]);
	});

	it('fails a direct Vitest invocation in a workflow step and a guide', () => {
		expect(toolProblems('workflow.yml', ['bunx vitest --run scripts/a.test.ts'])).toHaveLength(1);
		expect(toolProblems('workflow.yml', ['bun vitest --config vitest.tooling.config.ts --run'])).toHaveLength(1);
		expect(toolProblems('guide.md', codeLines('` +
	'```' +
	String.raw`sh\nbun run test:root # runs vitest\n` +
	'```' +
	String.raw`'))).toEqual([]);
	});
});
`;
