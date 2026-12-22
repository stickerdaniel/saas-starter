import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const DISCOVERY_DEADLINE_MS = 300_000;

/** The test files each member workspace's own Vitest config collects, by vitest list. */
export async function memberDiscovery(
	repository: string,
	workspaces: readonly string[]
): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
	const listings = workspaces.map((workspace) => {
		const directory = path.join(repository, workspace);
		const listing = run(
			process.execPath,
			[path.join(directory, 'node_modules/vitest/vitest.mjs'), 'list', '--filesOnly', '--json'],
			{
				cwd: directory,
				maxBuffer: 64 * 1024 * 1024,
				timeout: DISCOVERY_DEADLINE_MS,
				killSignal: 'SIGKILL'
			}
		);
		return { workspace, directory, listing };
	});
	const discovered = listings.map(async ({ workspace, directory, listing }) => {
		const { stdout } = await listing.catch((cause: Error & { killed?: boolean }) => {
			for (const { listing: sibling } of listings) sibling.child.kill('SIGKILL');
			const reason = cause.killed ? `ran past ${DISCOVERY_DEADLINE_MS / 1000} s` : 'failed';
			throw new Error(`vitest list ${reason} in ${workspace}: ${cause.message}`, { cause });
		});
		const files = (JSON.parse(stdout) as Array<{ file: string }>).map(({ file }) =>
			path.relative(directory, file).split(path.sep).join('/')
		);
		return [workspace, new Set(files)] as const;
	});
	return new Map(await Promise.all(discovered));
}
