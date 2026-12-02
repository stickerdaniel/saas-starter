import { existsSync, lstatSync, mkdirSync, readlinkSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPOSITORY_PACKAGES = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	'..',
	'node_modules'
);

const INSTALLED_PACKAGES = ['@confect/cli', '@confect/core', '@confect/server', 'convex', 'effect'];

export function installedEntry(
	name: string,
	store: string,
	packages: string = REPOSITORY_PACKAGES
): string {
	const entry = path.join(packages, name);
	if (lstatSync(entry).isSymbolicLink()) {
		return path.resolve(path.dirname(entry), readlinkSync(entry));
	}
	const stored = path.join(
		store,
		'node_modules/.bun',
		`${name.replace('/', '+')}@source`,
		'node_modules',
		name
	);
	if (!existsSync(stored)) {
		mkdirSync(path.dirname(stored), { recursive: true });
		symlinkSync(entry, stored, 'junction');
	}
	return stored;
}

export function linkInstalledPackages(nodeModules: string, store: string): void {
	for (const name of INSTALLED_PACKAGES) {
		const link = path.join(nodeModules, name);
		if (existsSync(link)) continue;
		mkdirSync(path.dirname(link), { recursive: true });
		symlinkSync(installedEntry(name, store), link, 'junction');
	}
}
