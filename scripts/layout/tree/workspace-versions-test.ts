export const WORKSPACE_VERSIONS_TEST = `import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { describe, expect, it } from 'vitest';
import { versionProblems, type Manifest } from './workspace-versions.ts';

function checkoutManifests(checkout: string): Map<string, Manifest> {
	const read = (path: string): Manifest => JSON.parse(readFileSync(join(checkout, path), 'utf8'));
	const root = read('package.json');
	const directories = (root.workspaces ?? []).flatMap((pattern) =>
		pattern.endsWith('/*')
			? readdirSync(join(checkout, pattern.slice(0, -2)), { withFileTypes: true })
					.filter((entry) => entry.isDirectory())
					.map((entry) => posix.join(pattern.slice(0, -2), entry.name))
			: [pattern]
	);
	return new Map([
		['package.json', root],
		...directories
			.map((directory) => posix.join(directory, 'package.json'))
			.filter((path) => existsSync(join(checkout, path)))
			.map((path) => [path, read(path)] as const)
	]);
}

describe('workspace versions of the checkout', () => {
	it('holds one exact version of each dependency across every manifest', () => {
		const checkout = spawnSync('git', ['rev-parse', '--show-toplevel'], {
			cwd: import.meta.dirname,
			encoding: 'utf8'
		}).stdout.trim();
		expect(versionProblems(checkoutManifests(checkout))).toEqual([]);
	});
});
`;
