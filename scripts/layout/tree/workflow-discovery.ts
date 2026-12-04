export const WORKFLOW_DISCOVERY = `import { spawnSync } from 'node:child_process';
import path from 'node:path';

const DISCOVERED = new Map<string, ReadonlySet<string>>();

/** The test files a member workspace's own Vitest config collects, by vitest list. */
export function memberDiscovery(repository: string, workspace: string): ReadonlySet<string> {
	const known = DISCOVERED.get(workspace);
	if (known !== undefined) return known;
	const directory = path.join(repository, workspace);
	const listed = spawnSync(
		process.execPath,
		[path.join(directory, 'node_modules/vitest/vitest.mjs'), 'list', '--filesOnly', '--json'],
		{ cwd: directory, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
	);
	if (listed.status !== 0) throw new Error(\`vitest list failed in \${workspace}: \${listed.stderr}\`);
	const files = new Set(
		(JSON.parse(listed.stdout) as Array<{ file: string }>).map(({ file }) =>
			path.relative(directory, file).split(path.sep).join('/')
		)
	);
	DISCOVERED.set(workspace, files);
	return files;
}
`;
