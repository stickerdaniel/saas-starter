import { checkAborted, type DeploymentExecution } from './execution';

const COMMIT_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const HEAD_READ_TRIES = 3;
export const HEAD_READ_TIMEOUT_MS = 30_000;

/** The build's commit SHA, or null when the platform names none. */
export function buildCommit(env: NodeJS.ProcessEnv): string | null {
	const commit = env.WORKERS_CI_COMMIT_SHA || env.CF_PAGES_COMMIT_SHA || env.VERCEL_GIT_COMMIT_SHA;
	return commit && COMMIT_SHA.test(commit) ? commit : null;
}

/**
 * Whether origin names `commit` as the head of `branch`. `unknown` covers a
 * build without a commit SHA, a missing ref and three failed reads.
 */
export type HeadRead = 'mine' | 'other' | 'unknown';

export async function readBranchHead(
	branch: string,
	commit: string | null,
	execution: DeploymentExecution,
	timeoutMs = HEAD_READ_TIMEOUT_MS
): Promise<HeadRead> {
	if (!commit || !COMMIT_SHA.test(commit)) return 'unknown';
	const ref = `refs/heads/${branch}`;
	for (let attempt = 1; attempt <= HEAD_READ_TRIES; attempt++) {
		checkAborted(execution.signal);
		const result = await execution.run({
			command: 'git',
			args: ['ls-remote', 'origin', ref],
			timeoutMs
		});
		checkAborted(execution.signal);
		if (!result.ok) continue;
		const head = result.stdout
			.split('\n')
			.map((line) => line.split('\t'))
			.find(([, name]) => name === ref)?.[0];
		if (!head) return 'unknown';
		return head === commit ? 'mine' : 'other';
	}
	return 'unknown';
}
