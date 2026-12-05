const CONVEX_SERVER_ERROR = /^\[CONVEX [QMA?]\([^)]*\)\] \[Request ID: [^\]]+\] Server Error/;
export const VERSION_CHECK_INTERVAL_MS = 30_000;

export function isConvexServerError(error: unknown): boolean {
	return (
		error instanceof Error &&
		error.name !== 'ConvexError' &&
		CONVEX_SERVER_ERROR.test(error.message)
	);
}

/**
 * Checks for a new deploy when a Convex call fails with a server error nobody
 * handled. Production redacts the cause, so an old bundle calling a function
 * whose arguments changed looks like any other server error.
 */
export function checkVersionOnConvexServerErrors(
	target: Window,
	check: () => Promise<unknown>,
	now: () => number = Date.now
): () => void {
	let lastCheck = Number.NEGATIVE_INFINITY;
	const onFailure = (error: unknown) => {
		if (!isConvexServerError(error)) return;
		const time = now();
		if (time - lastCheck < VERSION_CHECK_INTERVAL_MS) return;
		lastCheck = time;
		void check();
	};
	const onRejection = (event: PromiseRejectionEvent) => onFailure(event.reason);
	const onUncaught = (event: ErrorEvent) => onFailure(event.error);
	target.addEventListener('unhandledrejection', onRejection);
	target.addEventListener('error', onUncaught);
	return () => {
		target.removeEventListener('unhandledrejection', onRejection);
		target.removeEventListener('error', onUncaught);
	};
}
