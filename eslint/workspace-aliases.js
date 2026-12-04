import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function aliasesOf(directory, manifest) {
	const aliases = Object.fromEntries(
		Object.entries(manifest.imports ?? {})
			.filter(([, value]) => typeof value === 'string' && value.endsWith('/*'))
			.map(([key, value]) => [
				key.slice(0, -1),
				`${path.posix.join(directory, value.slice(0, -2))}/`
			])
	);
	const kit = [manifest.dependencies, manifest.devDependencies].some((section) =>
		Object.hasOwn(section ?? {}, '@sveltejs/kit')
	);
	return kit ? { ...aliases, '$lib/': `${path.posix.join(directory, 'src/lib')}/` } : aliases;
}

export function workspaceAliases(root, members) {
	return [
		...Object.entries(members).map(([directory, manifest]) => ({
			directory: `${directory}/`,
			aliases: aliasesOf(directory, manifest)
		})),
		{ directory: '', aliases: aliasesOf('', root) }
	];
}

export function readWorkspaceAliases(repository) {
	const read = (directory) =>
		JSON.parse(readFileSync(path.join(repository, directory, 'package.json'), 'utf8'));
	const root = read('');
	const members = (root.workspaces ?? [])
		.flatMap((pattern) =>
			pattern.endsWith('/*')
				? readdirSync(path.join(repository, pattern.slice(0, -2))).map(
						(name) => `${pattern.slice(0, -1)}${name}`
					)
				: [pattern]
		)
		.filter((directory) => existsSync(path.join(repository, directory, 'package.json')));
	return workspaceAliases(
		root,
		Object.fromEntries(members.map((directory) => [directory, read(directory)]))
	);
}

export const WORKSPACE_ALIASES = readWorkspaceAliases(
	fileURLToPath(new URL('..', import.meta.url))
);

export function workspaceOf(workspaces, relativePath) {
	return workspaces
		.filter(({ directory }) => relativePath.startsWith(directory))
		.reduce((longest, workspace) =>
			workspace.directory.length > longest.directory.length ? workspace : longest
		);
}

export function aliasOf(aliases, specifier) {
	const prefix = Object.keys(aliases)
		.filter((key) => specifier.startsWith(key))
		.reduce((longest, key) => (key.length > longest.length ? key : longest), '');
	return prefix ? { base: aliases[prefix], authored: specifier.slice(prefix.length) } : undefined;
}
