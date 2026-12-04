import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';
import { isPackageDirective, keyFor, referencesOf } from './check-workspace-graph.ts';

export type ExportValue = string | Readonly<Record<string, string>>;

export interface WorkspacePackage {
	readonly root: `${string}/`;
	readonly name: string;
	readonly exports: Readonly<Record<string, unknown>>;
	readonly imports?: Readonly<Record<string, unknown>>;
}

export interface PackageImport {
	readonly file: string;
	readonly specifier: string;
	readonly suite: boolean;
}

const TESTING = './testing/';
const READ = /\.(?:[cm]?[jt]s|[jt]sx|svelte|css)$/;
const PROJECT_FILE = /(?:^|\/)tsconfig[\w.-]*\.json$/;

export function packageSpecifiers(path: string, text: string): string[] {
	return referencesOf(path, text)
		.filter((reference) =>
			reference.stylesheet ? isPackageDirective(reference) : reference.kind === 'module'
		)
		.map(({ text: specifier }) => specifier);
}

function subpathOf(name: string, specifier: string): string | undefined {
	const bare = specifier.split('?')[0]!;
	if (bare === name) return '.';
	return bare.startsWith(`${name}/`) ? `./${bare.slice(name.length + 1)}` : undefined;
}

function entryOf(value: unknown): ExportValue | undefined {
	if (typeof value === 'string') return value;
	if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
	const entries = Object.entries(value);
	const targets = entries.filter(
		(entry): entry is [string, string] => typeof entry[1] === 'string'
	);
	return targets.length === entries.length ? Object.fromEntries(targets) : undefined;
}

const LITERAL_ENTRIES: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
	'eslint-plugin-saas-starter': { '.': [], './control-character-policy': [], './effect-scope': [] },
	'@repo/ui': { './primitives.css': ['style'], './tokens.css': ['style', 'default'] }
};

function entryProblems(workspace: WorkspacePackage, exists: (path: string) => boolean): string[] {
	const problems: string[] = [];
	const keysOf = new Map<string, string[]>();
	const literal = LITERAL_ENTRIES[workspace.name] ?? {};
	for (const [key, given] of Object.entries(workspace.exports)) {
		const value = entryOf(given);
		if (value === undefined) {
			problems.push(
				`${workspace.name} exports ${key} as ${JSON.stringify(given)}, which this check does not read`
			);
			continue;
		}
		const targets = typeof value === 'string' ? [value] : Object.values(value);
		const files = [...new Set(targets.map((target) => posix.join(workspace.root, target)))];
		for (const file of files) keysOf.set(file, [...(keysOf.get(file) ?? []), key]);
		for (const target of new Set(targets)) {
			if (!exists(posix.join(workspace.root, target)))
				problems.push(`${workspace.name} exports ${key} as ${target}, which names no file`);
		}
		if (files.length > 1)
			problems.push(
				`${workspace.name} exports ${key} as ${files.join(' and ')}, more than one file`
			);
		const conditions = literal[key];
		if (conditions !== undefined) {
			const missing = conditions.filter(
				(condition) => typeof value === 'string' || !Object.hasOwn(value, condition)
			);
			if (missing.length)
				problems.push(
					`${workspace.name} exports ${key} without the conditions ${missing.join(' and ')}`
				);
			continue;
		}
		if (typeof value !== 'string') {
			problems.push(
				`${workspace.name} exports ${key} under conditions, which only a literal entry may`
			);
			continue;
		}
		const path = key.startsWith(TESTING) ? `./${key.slice(TESTING.length)}` : key;
		if (path !== value)
			problems.push(`${workspace.name} exports ${key} as ${value}, which is another file`);
	}
	for (const [file, keys] of keysOf) {
		if (keys.length > 1)
			problems.push(`${workspace.name} exports ${file} as ${keys.sort().join(' and ')}`);
	}
	return problems;
}

/**
 * Why the `exports` maps of `packages` do not fit the imports of the tree: an entry that no file
 * of another workspace imports, an entry outside `./testing/` that only suite files import, a
 * package specifier that names no entry, an entry whose value names no file or another file
 * than its key, and a file that two entries name.
 */
export function exportProblems(
	packages: readonly WorkspacePackage[],
	imports: readonly PackageImport[],
	exists: (path: string) => boolean
): string[] {
	const problems: string[] = packages.flatMap((workspace) => entryProblems(workspace, exists));
	const importers = new Map<string, PackageImport[]>();
	for (const item of imports) {
		for (const workspace of packages) {
			const subpath = subpathOf(workspace.name, item.specifier);
			if (subpath === undefined || item.file.startsWith(workspace.root)) continue;
			const key = keyFor(Object.keys(workspace.exports), subpath)?.key;
			if (key === undefined) {
				problems.push(
					`${item.file} imports ${item.specifier}, which no exports entry of ${workspace.name} names`
				);
				continue;
			}
			const id = `${workspace.name}\t${key}`;
			importers.set(id, [...(importers.get(id) ?? []), item]);
		}
	}
	for (const workspace of packages) {
		for (const key of Object.keys(workspace.exports)) {
			const found = importers.get(`${workspace.name}\t${key}`) ?? [];
			if (!found.length) {
				problems.push(
					`${workspace.name} exports ${key}, which no file of another workspace imports`
				);
			} else if (!key.startsWith(TESTING) && found.every((item) => item.suite)) {
				problems.push(
					`${workspace.name} exports ${key} for suite files alone (${found.map((item) => item.file).join(', ')}); it belongs under ${TESTING}`
				);
			}
		}
	}
	return problems.sort();
}

export function checkoutFiles(checkout: string): string[] {
	const listed = spawnSync('git', ['ls-files', '-co', '--exclude-per-directory=.gitignore', '-z'], {
		cwd: checkout,
		encoding: 'utf8',
		maxBuffer: 64 * 1024 * 1024
	});
	if (listed.status !== 0) throw new Error(`git ls-files failed in ${checkout}: ${listed.stderr}`);
	return [...new Set(listed.stdout.split('\0'))]
		.filter(
			(path) => path && existsSync(join(checkout, path)) && statSync(join(checkout, path)).isFile()
		)
		.sort();
}

/** The member packages of the root manifest's `workspaces` among `files`, with their `exports` maps. */
export function readWorkspacePackages(
	checkout: string,
	files: readonly string[]
): WorkspacePackage[] {
	const root: { workspaces?: string[] } = JSON.parse(
		readFileSync(join(checkout, 'package.json'), 'utf8')
	);
	const member = (path: string) =>
		(root.workspaces ?? []).some((pattern) =>
			pattern.endsWith('/*')
				? posix.dirname(posix.dirname(path)) === pattern.slice(0, -2)
				: posix.dirname(path) === pattern
		);
	return files
		.filter((path) => path.endsWith('/package.json') && member(path))
		.map((path) => {
			const manifest: {
				name: string;
				exports?: Record<string, unknown> | string;
				imports?: Record<string, unknown>;
			} = JSON.parse(readFileSync(join(checkout, path), 'utf8'));
			const exports =
				typeof manifest.exports === 'string' ? { '.': manifest.exports } : (manifest.exports ?? {});
			return {
				root: `${posix.dirname(path)}/` as const,
				name: manifest.name,
				exports,
				imports: manifest.imports ?? {}
			};
		});
}

/** The package specifier that an imports entry of the importer's workspace gives `specifier`. */
function aliasedPackage(
	packages: readonly WorkspacePackage[],
	file: string,
	specifier: string
): string {
	if (!specifier.startsWith('#')) return specifier;
	const holder = packages.find(({ root }) => file.startsWith(root));
	const imports = holder?.imports ?? {};
	const found = keyFor(Object.keys(imports), specifier);
	if (!found) return specifier;
	const value = imports[found.key];
	if (typeof value !== 'string') return specifier;
	const target = found.match === undefined ? value : value.replaceAll('*', found.match);
	return target.startsWith('.') || target.startsWith('/') ? specifier : target;
}

/** Every import of a workspace package by name, or through an imports entry, in `files`. */
export function readPackageImports(
	checkout: string,
	files: readonly string[],
	packages: readonly WorkspacePackage[],
	isSuite: (path: string) => boolean
): PackageImport[] {
	const names = packages.map((workspace) => workspace.name);
	return files
		.filter(
			(path) =>
				(READ.test(path) || PROJECT_FILE.test(path)) && !path.split('/').includes('node_modules')
		)
		.flatMap((file) =>
			packageSpecifiers(file, readFileSync(join(checkout, file), 'utf8'))
				.map((specifier) => aliasedPackage(packages, file, specifier))
				.filter((specifier) => names.some((name) => subpathOf(name, specifier) !== undefined))
				.map((specifier) => ({ file, specifier, suite: isSuite(file) }))
		);
}
