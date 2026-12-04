import { spawnSync } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix, relative, sep } from 'node:path';
import { treeText } from './replacements.ts';
import { StaleInput, type Run } from './run.ts';

export const INSTALL_OUTPUTS: readonly string[] = [
	'.svelte-kit/',
	'src/lib/emails/generated/',
	'src/lib/confect/convex-env.d.ts',
	'src/lib/confect/support/instructions.generated.ts'
];

function git(cwd: string, args: readonly string[], input?: string): string {
	const result = spawnSync('git', args, {
		cwd,
		encoding: 'utf8',
		input,
		maxBuffer: 64 * 1024 * 1024
	});
	if (result.status !== 0 && !(args[0] === 'check-ignore' && result.status === 1)) {
		throw new Error(`git ${args.join(' ')} failed in ${cwd}: ${result.stderr}`);
	}
	return result.stdout;
}

const entries = (output: string) => output.split('\0').filter(Boolean);

function treeIgnored(
	run: Run,
	paths: readonly string[],
	ignoredRules: readonly string[],
	localExclude = true
): Set<string> {
	const scratch = mkdtempSync(join(tmpdir(), 'layout-ignores-'));
	try {
		git(scratch, ['init', '--quiet']);
		const exclude = git(run.checkout, [
			'rev-parse',
			'--path-format=absolute',
			'--git-path',
			'info/exclude'
		]).trim();
		writeFileSync(
			join(scratch, '.git/info/exclude'),
			localExclude && existsSync(exclude) ? readFileSync(exclude, 'utf8') : ''
		);
		for (const from of run.flatPaths.filter((path) => posix.basename(path) === '.gitignore')) {
			const to = run.table.place(from)?.to;
			if (!to) continue;
			mkdirSync(dirname(join(scratch, to)), { recursive: true });
			writeFileSync(join(scratch, to), treeText(run, from));
		}
		for (const path of ignoredRules) {
			mkdirSync(dirname(join(scratch, path)), { recursive: true });
			writeFileSync(join(scratch, path), readFileSync(join(run.checkout, path)));
		}
		return new Set(
			entries(git(scratch, ['check-ignore', '--no-index', '--stdin', '-z'], paths.join('\0')))
		);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

const isOutput = (path: string) =>
	INSTALL_OUTPUTS.some((output) =>
		output.endsWith('/') ? path.startsWith(output) : path === output
	);
function filesBelow(run: Run, directory: string): string[] {
	return readdirSync(join(run.checkout, directory), { recursive: true, withFileTypes: true })
		.filter((entry) => !entry.isDirectory())
		.map((entry) =>
			posix.join(relative(run.checkout, entry.parentPath).split(sep).join('/'), entry.name)
		);
}

export function exposedOutputs(run: Run): {
	readonly files: string[];
	readonly problems: string[];
} {
	const ignored = entries(
		git(run.checkout, [
			'ls-files',
			'--others',
			'--ignored',
			'--exclude-standard',
			'--directory',
			'-z'
		])
	);
	const ignoredRules = entries(
		git(run.checkout, [
			'ls-files',
			'--others',
			'--ignored',
			'--exclude-standard',
			'-z',
			'--',
			':(glob)**/.gitignore'
		])
	);
	const kept = treeIgnored(run, ignored, ignoredRules);
	const open = ignored.filter((path) => !kept.has(path));
	const below = open.filter((path) => path.endsWith('/')).flatMap((path) => filesBelow(run, path));
	const keptBelow = treeIgnored(run, below, ignoredRules);
	const exposed = [
		...new Set([
			...open.filter((path) => !path.endsWith('/')),
			...below.filter((path) => !keptBelow.has(path))
		])
	];
	const images = run.flatPaths.flatMap((from) => {
		const to = run.table.place(from)?.to;
		return to ? [{ from, to }] : [];
	});
	const ignoredImages = treeIgnored(
		run,
		images.map(({ to }) => to),
		ignoredRules,
		false
	);
	return {
		files: exposed.filter(isOutput),
		problems: [
			...exposed
				.filter((path) => !isOutput(path))
				.map(
					(path) =>
						`${path} is ignored on the flat tree, and the ignore rules of the tree leave it untracked; move or remove it before the generator runs`
				),
			...images
				.filter(({ to }) => ignoredImages.has(to))
				.map(
					({ from, to }) =>
						`${from} is tracked, and the ignore rules of the tree ignore its place ${to}; untrack it or change the ignore rules before the generator runs`
				)
		]
	};
}

export function verifyIgnoredOutputs(run: Run): void {
	const { problems } = exposedOutputs(run);
	if (problems.length) throw new StaleInput(problems.join('\n'));
}

export function removeFlatOutputs(run: Run): void {
	const directories = new Set<string>();
	for (const file of exposedOutputs(run).files) {
		rmSync(join(run.checkout, file));
		for (let parent = posix.dirname(file); parent !== '.'; parent = posix.dirname(parent)) {
			directories.add(parent);
		}
	}
	for (const directory of [...directories].sort((a, b) => b.length - a.length)) {
		const absolute = join(run.checkout, directory);
		if (existsSync(absolute) && readdirSync(absolute).length === 0)
			rmSync(absolute, { recursive: true });
	}
}
