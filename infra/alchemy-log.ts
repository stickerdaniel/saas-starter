import { stripVTControlCharacters } from 'node:util';

const LOG_LINE = /^\[\d{2}:\d{2}:\d{2}\.\d{3}\] [A-Z]+: \[([^\]]+)\] (.*)$/;

export function parseLogLine(
	raw: string
): { readonly fqn: string; readonly text: string } | undefined {
	const [, fqn, text] = LOG_LINE.exec(stripVTControlCharacters(raw).trimEnd()) ?? [];
	return fqn === undefined || text === undefined ? undefined : { fqn, text };
}
