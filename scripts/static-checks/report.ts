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

/** A gate that cannot see its input must never report success. */
export function fail(message: string, hint?: string): never {
	console.error(`${colors.red}${sanitizeTerminalField(message)}${colors.reset}`);
	if (hint) console.error(sanitizeTerminalText(hint));
	process.exit(1);
}

export function printHeader(step: number, title: string): void {
	console.log(`${colors.bold}${step}. ${title}${colors.reset}`);
	console.log('======================================================');
}
