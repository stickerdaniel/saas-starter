import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';

interface Manifest {
	dependencies?: Record<string, string>;
	optionalDependencies?: Record<string, string>;
	peerDependencies?: Record<string, string>;
}

function installedPackage(name: string, from: string): string | undefined {
	const segments = name.split('/');
	let directory = from;
	while (true) {
		const candidate = path.join(directory, 'node_modules', ...segments);
		if (existsSync(path.join(candidate, 'package.json'))) return realpathSync(candidate);
		const parent = path.dirname(directory);
		if (parent === directory) return undefined;
		directory = parent;
	}
}

export function installedClosure(from: string, names: readonly string[]): Map<string, string> {
	const pending = names.map((name) => {
		const directory = installedPackage(name, from);
		if (directory === undefined) {
			throw new Error(`Packed fixture dependency is not installed: ${name}`);
		}
		return { name, directory };
	});
	const directories = new Map<string, string>();
	for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
		const { name, directory } = next;
		if (directories.has(name)) continue;
		directories.set(name, directory);
		const manifest = JSON.parse(
			readFileSync(path.join(directory, 'package.json'), 'utf8')
		) as Manifest;
		for (const dependency of Object.keys({
			...manifest.dependencies,
			...manifest.optionalDependencies,
			...manifest.peerDependencies
		})) {
			const installed = installedPackage(dependency, directory);
			if (installed !== undefined) pending.push({ name: dependency, directory: installed });
		}
	}
	return directories;
}
