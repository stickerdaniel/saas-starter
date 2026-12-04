import path from 'node:path';

const TOOLS = new Set([
	'eslint',
	'oxlint',
	'prettier',
	'vitest',
	'svelte-check',
	'tsc',
	'knip',
	'turbo',
	'nx'
]);
const RUN = /\bbun run((?: --(?:cwd|filter) \S+)*) ([\w:.-]*\w)(?![\w./-])/g;
const DIRECT = /\bbun (?!run\b)((?:\.\.?\/)?[\w@-][\w./@-]*\.(?:ts|js|mjs|cjs))(?![\w./-])/g;
const ROOT_DIRECTORY_ROW = /^\|\s*Root directory\s*\|\s*`?([\w./-]+)`?\s*\|/m;
const FENCE = /^\s*```/;

export interface Manifest {
	readonly directory: string;
	readonly name: string;
	readonly scripts: Readonly<Record<string, string>>;
}

/** The manifests of a checkout and its tests for a file and a directory, by repository path. */
export interface Surface {
	readonly manifests: readonly Manifest[];
	readonly isFile: (relative: string) => boolean;
	readonly isDirectory: (relative: string) => boolean;
}

export interface Problem {
	readonly where: string;
	readonly problem: string;
}

/** The directory each line's commands start in: a `cd` in a fenced block, or a Root directory row. */
function lineBases(text: string, isDirectory: Surface['isDirectory']): string[] {
	const tableBase = ROOT_DIRECTORY_ROW.exec(text)?.[1] ?? '';
	let fenced = false;
	let blockBase = '';
	return text.split('\n').map((line) => {
		if (FENCE.test(line)) {
			fenced = !fenced;
			blockBase = '';
			return '';
		}
		const cd = fenced ? /^\s*(?:\$\s*)?cd ([\w./-]+)\s*(?:$|&&)/.exec(line) : null;
		if (cd) {
			const next = path.posix.normalize(path.posix.join(blockBase, cd[1]!)).replace(/^\.$/, '');
			blockBase = isDirectory(next) ? next : '';
		}
		if (fenced) return blockBase;
		return line.startsWith('|') ? tableBase : '';
	});
}

function addressed(
	manifests: readonly Manifest[],
	base: string,
	flags: string
): Manifest | undefined | 'many' {
	let directory = base;
	for (const [, flag, value] of flags.matchAll(/--(cwd|filter) (\S+)/g)) {
		const target = value!.replace(/^['"]|['"]$/g, '');
		if (target.includes('*')) return 'many';
		if (flag === 'cwd') directory = path.posix.normalize(path.posix.join(directory, target));
		else return manifests.find((manifest) => manifest.name === target);
	}
	return manifests.find((manifest) => manifest.directory === directory.replace(/^\.$/, ''));
}

/** Each `bun run` script the addressed manifest lacks and each `bun <file>` that is no file. */
export function commandProblems(file: string, text: string, surface: Surface): Problem[] {
	const { manifests, isFile } = surface;
	const bases = lineBases(text, surface.isDirectory);
	return text.split('\n').flatMap((line, index) => {
		const base = bases[index] ?? '';
		const where = `${file}:${index + 1}`;
		const problems: Problem[] = [];
		for (const [, flags = '', script] of line.matchAll(RUN)) {
			const manifest = addressed(manifests, base, flags);
			if (manifest === 'many' || manifest?.scripts[script!] !== undefined) continue;
			const owners = manifests.filter((candidate) => candidate.scripts[script!] !== undefined);
			const rewrite = owners.length
				? `; rewrite to ${owners.map((owner) => `bun run --filter ${owner.name} ${script}`).join(' or ')}`
				: '';
			problems.push({
				where,
				problem: `bun run ${script} names no script of ${manifest?.directory || base || 'the root'}${rewrite}`
			});
		}
		for (const [, target] of line.matchAll(DIRECT)) {
			const relative = path.posix.normalize(path.posix.join(base, target!));
			if (isFile(relative)) continue;
			const moved = manifests
				.map((manifest) => path.posix.join(manifest.directory, target!))
				.filter((candidate) => candidate !== relative && isFile(candidate));
			const rewrite = moved.length ? `; rewrite to bun ${moved.join(' or bun ')}` : '';
			problems.push({
				where,
				problem: `bun ${target} names no file from ${base || 'the root'}${rewrite}`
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

/** Each command of `lines` that starts a tool by its binary name instead of a package script. */
export function toolProblems(file: string, lines: readonly string[]): Problem[] {
	return lines.flatMap((line, index) =>
		commandsOf(line).flatMap((command) => {
			const tool = invokedTool(command);
			return tool
				? [
						{
							where: `${file}:${index + 1}`,
							problem: `${command} invokes ${tool} by its binary name`
						}
					]
				: [];
		})
	);
}

/** The lines of `text` inside fenced code blocks, and an empty line for every other line. */
export function codeLines(text: string): string[] {
	let fenced = false;
	return text.split('\n').map((line) => {
		if (FENCE.test(line)) {
			fenced = !fenced;
			return '';
		}
		return fenced ? line : '';
	});
}

/** Every line of every `run` value in a parsed workflow. */
export function runLines(value: unknown): string[] {
	if (Array.isArray(value)) return value.flatMap(runLines);
	if (typeof value !== 'object' || value === null) return [];
	return Object.entries(value).flatMap(([key, entry]) =>
		key === 'run' && typeof entry === 'string' ? entry.split('\n') : runLines(entry)
	);
}
