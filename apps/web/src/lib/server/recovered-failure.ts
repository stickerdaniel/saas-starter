import { ConvexError } from 'convex/values';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import { dev } from '$app/env';
import { loadedSentry } from '#lib/monitoring/sentry.js';
import { logFailureRecord, type FailureRecordFields } from '#lib/server/failure-record.js';
import { getConvexErrorCode } from '#lib/utils/convex-errors.js';

// Refusals the backend sends on purpose: no or a stale session, a missing or a
// forbidden document. A load that falls back from one works as designed.
const REFUSAL_CODES = new Set(['UNAUTHENTICATED', 'NOT_FOUND', 'FORBIDDEN']);

/** The code of a refusal the backend sent on purpose, undefined for any other error. */
export function refusalCode(error: unknown): string | undefined {
	try {
		if (!(error instanceof ConvexError)) return undefined;
		// Better Auth's `getAuthUser` throws a bare string with no code.
		if (error.data === 'Unauthenticated') return 'UNAUTHENTICATED';
		const code = getConvexErrorCode(error);
		return code !== undefined && REFUSAL_CODES.has(code) ? code : undefined;
	} catch {
		// An error that cannot be inspected is no refusal the backend sent.
		return undefined;
	}
}

/**
 * Report a server failure the caller caught and recovered from, for example by
 * returning fallback data. A failure the caller rethrows needs no call here:
 * `handleError` reports it.
 *
 * Outside dev, the console gets a `server.recovered_failure` record of the
 * failure's shape: types, causes, stack frames and engine wording, never a
 * message, because a message, a cause and the request path can carry user
 * input. Sentry, once loaded, gets the error under the record's diagnostic id,
 * projected by `sentry.ts` onto the same shape, except for a backend refusal,
 * which logs a warning with its code instead. Never throws, so the fallback
 * stays intact.
 */
export function reportRecoveredFailure(
	label: string,
	error: unknown,
	fields: Omit<FailureRecordFields, 'label' | 'code'> = {}
): void {
	const code = refusalCode(error);
	let diagnosticId: string | undefined;
	try {
		if (dev) console.error(label, error);
		else
			diagnosticId = logFailureRecord(
				code ? 'warn' : 'error',
				'server.recovered_failure',
				{ label, ...fields, code },
				code ? undefined : error
			);
	} catch {
		// A broken console cannot be reported to, and must not cost the capture.
	}
	if (code) return;
	try {
		loadedSentry()?.captureException(error, {
			mechanism: { type: 'recovered_failure', handled: true },
			...(diagnosticId && { captureContext: { contexts: { correlation: { diagnosticId } } } })
		});
	} catch {
		// Reporting is best effort. The console line above already names the failure.
	}
}

export const recoverWith =
	<B>(label: string, fallback: B) =>
	<A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A | B, never, R> =>
		Effect.catchCause(effect, (cause) =>
			Effect.sync(() => {
				reportRecoveredFailure(label, Cause.squash(cause));
				return fallback;
			})
		);
