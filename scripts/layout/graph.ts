import { spawnSync } from 'node:child_process';
import { readText, StaleInput, treeFiles, type Run } from './run.ts';

export interface Member {
	readonly root: string;
	readonly name: string;
	readonly depends: readonly string[];
}

const SPARSE_LIST = /^( *)sparse-checkout: \|\n((?:\1 {2}.*\n)+)/gm;
const DEPENDENCY_SECTIONS = [
	'dependencies',
	'devDependencies',
	'peerDependencies',
	'optionalDependencies'
] as const;

export function sparseProblems(
	workflows: ReadonlyMap<string, string>,
	members: readonly Member[]
): string[] {
	const byName = new Map(members.map((member) => [member.name, member]));
	return [...workflows].flatMap(([file, text]) =>
		[...text.matchAll(SPARSE_LIST)].flatMap((match) => {
			const entries = match[2]!
				.split('\n')
				.map((entry) => entry.trim().replace(/^\//, ''))
				.filter(Boolean);
			const holds = (path: string) =>
				entries.some((entry) => (entry.endsWith('/') ? path.startsWith(entry) : entry === path));
			const manifest = (member: Member) => `${member.root}package.json`;
			const problems: string[] = [];
			const seen = new Set<Member>();
			const pending = members.filter((member) => holds(manifest(member)));
			for (const member of pending) {
				if (seen.has(member)) continue;
				seen.add(member);
				for (const name of member.depends) {
					const needed = byName.get(name);
					if (needed === undefined) continue;
					if (!holds(manifest(needed)))
						problems.push(
							`${file}: the sparse checkout holds ${manifest(member)}, which depends on ${name}, and leaves out ${manifest(needed)}`
						);
					pending.push(needed);
				}
			}
			return problems;
		})
	);
}

function treeMembers(run: Run): Member[] {
	const files = treeFiles(run);
	const patterns = JSON.parse(readText(run, 'package.json')).workspaces ?? [];
	const roots = (patterns as string[]).flatMap((pattern) =>
		pattern.endsWith('/*')
			? files.flatMap((file) => {
					const parent = `${pattern.slice(0, -1)}`;
					const rest = file.startsWith(parent) ? file.slice(parent.length).split('/') : [];
					return rest.length === 2 && rest[1] === 'package.json' ? [`${parent}${rest[0]}/`] : [];
				})
			: files.includes(`${pattern}/package.json`)
				? [`${pattern}/`]
				: []
	);
	return roots.map((root) => {
		const manifest = JSON.parse(readText(run, `${root}package.json`));
		return {
			root,
			name: manifest.name ?? root,
			depends: DEPENDENCY_SECTIONS.flatMap((section) =>
				Object.entries((manifest[section] ?? {}) as Record<string, string>)
					.filter(([, spec]) => spec.startsWith('workspace:'))
					.map(([name]) => name)
			)
		};
	});
}

export function checkSparseCheckouts(run: Run): void {
	const workflows = new Map(
		treeFiles(run)
			.filter((file) => /^\.github\/(?:workflows|actions)\/.+\.ya?ml$/.test(file))
			.map((file) => [file, readText(run, file)])
	);
	const problems = sparseProblems(workflows, treeMembers(run));
	if (problems.length) {
		throw new StaleInput(
			`A sparse checkout leaves out a manifest that its frozen install needs:\n${problems.join('\n')}`
		);
	}
}

export function checkIgnores(run: Run): void {
	const result = spawnSync('git', ['check-ignore', '--no-index', '--stdin'], {
		cwd: run.checkout,
		encoding: 'utf8',
		input: treeFiles(run).join('\n'),
		maxBuffer: 64 * 1024 * 1024
	});
	const ignored = result.stdout.split('\n').filter(Boolean);
	if (result.status !== 0 && result.status !== 1) {
		throw new Error(`git check-ignore failed: ${result.stderr}`);
	}
	if (ignored.length) {
		throw new StaleInput(
			`The ignore rules of the tree ignore paths that the tree tracks:\n${ignored.join('\n')}`
		);
	}
}

export function checkGraph(run: Run): void {
	if (!run.inputs.repositoryChecks) return;
	const result = spawnSync(
		process.execPath,
		['scripts/check-workspace-graph.ts', '--files-from=-'],
		{
			cwd: run.checkout,
			encoding: 'utf8',
			input: treeFiles(run).join('\0'),
			maxBuffer: 64 * 1024 * 1024
		}
	);
	if (result.status !== 0) {
		throw new StaleInput(
			`The workspace graph check fails on the tree:\n${result.stderr.trimEnd()}`
		);
	}
}
