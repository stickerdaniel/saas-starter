import { prettyLine } from 'alchemy/Util/ConsoleSink';

type Line = Omit<Parameters<typeof prettyLine>[0], 'date'>;

export const alchemyLines = (lines: readonly Line[]) =>
	lines.map((line) => `${prettyLine({ date: new Date(0), ...line })}\n`).join('');
