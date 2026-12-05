import type { BaseConvexClient, FunctionResult } from 'convex/browser';

const SERVER_ERROR = /^(\[CONVEX [QMA?]\([^)]*\)\] )?\[Request ID: [^\]]+\] Server Error/;
export const VERSION_CHECK_INTERVAL_MS = 30_000;

export function isConvexServerError(error: unknown): boolean {
	return error instanceof Error && error.name !== 'ConvexError' && SERVER_ERROR.test(error.message);
}

function isServerFailure(result: FunctionResult | undefined): boolean {
	return (
		result !== undefined &&
		!result.success &&
		result.errorData === undefined &&
		SERVER_ERROR.test(result.errorMessage)
	);
}

/**
 * Checks for a new deploy as soon as a Convex call fails with a server error:
 * a query result, or a mutation or action nobody handled. Production redacts the
 * cause, so an old bundle calling a function whose arguments changed looks like
 * any other server error.
 */
export function checkVersionOnConvexServerErrors(
	target: Window,
	convex: Pick<BaseConvexClient, 'addOnTransitionHandler'>,
	check: () => Promise<unknown>,
	now: () => number = Date.now
): () => void {
	let lastCheck = Number.NEGATIVE_INFINITY;
	const attempt = () => {
		const time = now();
		if (time - lastCheck < VERSION_CHECK_INTERVAL_MS) return;
		lastCheck = time;
		void check();
	};
	const onError = (error: unknown) => {
		if (isConvexServerError(error)) attempt();
	};
	const onRejection = (event: PromiseRejectionEvent) => onError(event.reason);
	const onUncaught = (event: ErrorEvent) => onError(event.error);
	const stopTransitions = convex.addOnTransitionHandler(({ queries }) => {
		const failed = queries.some(
			({ modification }) => modification.kind === 'Updated' && isServerFailure(modification.result)
		);
		if (failed) attempt();
	});
	target.addEventListener('unhandledrejection', onRejection);
	target.addEventListener('error', onUncaught);
	return () => {
		stopTransitions();
		target.removeEventListener('unhandledrejection', onRejection);
		target.removeEventListener('error', onUncaught);
	};
}
