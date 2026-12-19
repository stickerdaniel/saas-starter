import { ConvexError } from 'convex/values';

const NESTED_CONVEX_ERROR = /^(?:Uncaught Error: )*Uncaught ConvexError: (.+)$/;

/**
 * The `data` of a `ConvexError`. A `ConvexError` from a mutation that a
 * component mutation calls, such as a Better Auth trigger, reaches the action
 * as a plain `Error` whose first message line carries the data as JSON.
 */
export const convexErrorData = (error: unknown): unknown => {
	if (error instanceof ConvexError) return error.data;
	if (!(error instanceof Error)) return undefined;
	const json = NESTED_CONVEX_ERROR.exec(error.message.split('\n', 1)[0] ?? '')?.[1];
	if (json === undefined) return undefined;
	try {
		return JSON.parse(json);
	} catch {
		return undefined;
	}
};
