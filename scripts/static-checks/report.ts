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

/** A gate that cannot see its input must never report success. */
export function fail(message: string, hint?: string): never {
	showTitle();
	console.error(`${colors.red}${sanitizeTerminalField(message)}${colors.reset}`);
	if (hint) console.error(sanitizeTerminalText(hint));
	process.exit(1);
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
