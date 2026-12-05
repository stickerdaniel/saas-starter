export const RUN_KEY_ACTIONS = [
	'deployment:functions:runInternalMutations',
	'deployment:functions:runInternalQueries',
	'deployment:env:view'
] as const;

export const CONVEX_EXPIRY_MARGIN_MS = 30 * 60_000;

export interface Attempt {
	readonly id: string;
	readonly startedAt: number;
	readonly jobTimeoutMinutes: number;
}

export interface RunKey {
	readonly name: string;
	readonly expiresAt: number;
	readonly allowedActions: readonly string[];
}

export function runKey(attempt: Attempt): RunKey {
	if (!Number.isInteger(attempt.jobTimeoutMinutes) || attempt.jobTimeoutMinutes <= 0)
		throw new Error('The job timeout must be a positive number of minutes.');
	return {
		name: `release-${attempt.id}`,
		expiresAt: attempt.startedAt + attempt.jobTimeoutMinutes * 60_000 + CONVEX_EXPIRY_MARGIN_MS,
		allowedActions: RUN_KEY_ACTIONS
	};
}

export const runKeyProps = <Deployment>(
	deployment: Deployment,
	key: Pick<RunKey, 'name' | 'expiresAt'>
) => ({
	deployment,
	name: key.name,
	expiresAt: key.expiresAt,
	allowedActions: [...RUN_KEY_ACTIONS]
});
