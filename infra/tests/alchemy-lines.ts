import { prettyLine } from 'alchemy/Util/ConsoleSink';

export const NOTE_DASH = String.fromCodePoint(0x2014);

type Line = Omit<Parameters<typeof prettyLine>[0], 'date'>;

export const alchemyLines = (lines: readonly Line[]) =>
	lines.map((line) => `${prettyLine({ date: new Date(0), ...line })}\n`).join('');
