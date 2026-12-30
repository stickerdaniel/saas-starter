import { sanitizeTerminalField, sanitizeTerminalText } from '../terminal-output';

// ANSI colors for direct terminal runs. Wrappers set NO_COLOR before sanitizing output.
export const colors =
	process.env.NO_COLOR === undefined
		? {
				reset: '\x1b[0m',
				bold: '\x1b[1m',
				green: '\x1b[32m',
				yellow: '\x1b[33m',
				red: '\x1b[31m'
			}
		: { reset: '', bold: '', green: '', yellow: '', red: '' };

/**
 * A brief run prints what a step reports, and nothing for a step that reports nothing. The
 * title of a step stays here until its first line.
 */
let brief = false;
let heldTitle: string | undefined;

export function reportBriefly(): void {
	brief = true;
}

export function isBrief(): boolean {
	return brief;
}

/** Prints the title a brief run holds. Call it before a line that needs the reader. */
export function showTitle(): void {
	if (heldTitle !== undefined) console.log(heldTitle);
	heldTitle = undefined;
}

/** A line that only says what a green step covered. */
export function note(line = ''): void {
	if (!brief) console.log(line);
}

/** A failure whose output is already printed. */
class ReportedFailure extends Error {
	constructor(readonly status: number) {
		super(`A check failed with status ${status}`);
	}
}

let stepOpen = false;

/** Ends the open step after its failure is printed, or the whole run outside a step. */
export function stop(status: number): never {
	if (stepOpen) throw new ReportedFailure(status);
	process.exit(status);
}

/** Runs one step to its end or its reported failure, and answers the status it ended with. */
export async function statusOfStep(body: () => void | Promise<void>): Promise<number> {
	stepOpen = true;
	try {
		await body();
		return 0;
	} catch (error) {
		if (error instanceof ReportedFailure) return error.status;
		throw error;
	} finally {
		stepOpen = false;
	}
}

/** Runs every part of a step, so one run reports them all, then stops with the first failure. */
export async function runEveryPart<T>(
	parts: Iterable<T>,
	runPart: (part: T) => Promise<void>
): Promise<void> {
	let failed = 0;
	for (const part of parts) {
		try {
			await runPart(part);
		} catch (error) {
			if (!(error instanceof ReportedFailure)) throw error;
			failed ||= error.status;
		}
	}
	if (failed !== 0) stop(failed);
}

/** A gate that cannot see its input must never report success. */
export function fail(message: string, hint?: string): never {
	showTitle();
	console.error(`${colors.red}${sanitizeTerminalField(message)}${colors.reset}`);
	if (hint) console.error(sanitizeTerminalText(hint));
	stop(1);
}

export const RULE = '======================================================';

export function printHeader(step: number, title: string): void {
	const heading = `${colors.bold}${step}. ${title}${colors.reset}`;
	if (brief) {
		heldTitle = heading;
		return;
	}
	console.log(heading);
	console.log(RULE);
}
