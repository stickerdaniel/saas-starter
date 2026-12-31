import { existsSync, readFileSync } from 'fs';
import path from 'path';
import { REPO_ROOT } from './paths';
import { fail } from './report';

/**
 * Refuses the run when `directory` has its own bun.lock and lacks a package its package.json
 * names. The deploy stack is such a directory, which the root install leaves out. The checks
 * would report its imports and dependencies instead of the cause. The packages decide, not
 * `node_modules`: `tsc` creates that folder for its build info.
 */
export function assertInstalled(directory: string): void {
	const inDirectory = (...entry: string[]) => path.join(REPO_ROOT, directory, ...entry);
	if (!existsSync(inDirectory('bun.lock'))) return;
	const { dependencies, devDependencies } = JSON.parse(
		readFileSync(inDirectory('package.json'), 'utf8')
	) as Partial<Record<'dependencies' | 'devDependencies', Record<string, string>>>;
	const missing = Object.keys({ ...dependencies, ...devDependencies }).filter(
		(name) => !existsSync(inDirectory('node_modules', name))
	);
	if (missing.length === 0) return;
	const name = path.posix.join(directory);
	fail(
		`${path.posix.join(name, '/')} has its own bun.lock, but its packages are not installed: ${missing.join(', ')}.`,
		`  Run \`bun install --frozen-lockfile --cwd ${name.replace(/\/$/, '')}\`, then retry.`
	);
}
