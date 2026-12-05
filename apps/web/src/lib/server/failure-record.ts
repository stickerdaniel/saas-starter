import { newDiagnosticId, recordLines } from '#lib/diagnostics/describe-error.js';
import { failureShape } from '#lib/diagnostics/sentry-projection.js';

/**
 * The part size for a log line. Docker's journald driver splits a message
 * above 16 KiB into partial records.
 */
const LOG_PART_BYTES = 8 * 1024;

const HTTP_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);

export type FailureRecordFields = {
	/** A fixed label the call site owns. */
	label?: string;
	/** A name from a closed set the call site owns, such as a frame kind. */
	operation?: string;
	status?: number;
	/** An error code this repository defines, never a provider's. */
	code?: string;
	/** Request method. Anything but a standard method is written as `OTHER`. */
	method?: string;
	/** A route template, never the concrete path. `null` means no route matched. */
	route?: string | null;
};

/**
 * Writes `{ event, diagnosticId, ...fields, error }` to the console as one JSON
 * line, or as numbered parts under one `diagnosticId` when it is larger than a
 * line may be, and returns that id. A given `error` is written as its shape
 * from `failureShape`: types, causes, stack frames and engine wording, never a
 * message that can quote user input. Throws only when the console does.
 */
export function logFailureRecord(
	level: 'error' | 'warn',
	event: string,
	fields: FailureRecordFields,
	error?: unknown
): string {
	const diagnosticId = newDiagnosticId();
	const { method, ...rest } = fields;
	const record = {
		event,
		diagnosticId,
		...rest,
		...(method === undefined ? {} : { method: HTTP_METHODS.has(method) ? method : 'OTHER' }),
		...(error === undefined ? {} : { error: failureShape(error) })
	};
	for (const line of recordLines(record, LOG_PART_BYTES)) {
		if (level === 'error') console.error(line);
		else console.warn(line);
	}
	return diagnosticId;
}
