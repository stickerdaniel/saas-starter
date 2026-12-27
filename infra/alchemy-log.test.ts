import { describe, expect, it } from 'bun:test';
import { parseLogLine } from './alchemy-log.ts';
import { alchemyLines } from './tests/alchemy-lines.ts';

const rendered = (colors: boolean, resource?: string) =>
	alchemyLines([
		{ level: 'Error', text: 'fail: exit code 1', colors, ...(resource && { resource }) }
	]);

describe('parseLogLine', () => {
	it.each([true, false])(
		'reads resource and text from a line the installed Alchemy prints, colors %p',
		(colors) => {
			expect(parseLogLine(rendered(colors, 'Site/Web'))).toEqual({
				fqn: 'Site/Web',
				text: 'fail: exit code 1'
			});
		}
	);

	it('skips a line that names no resource', () => {
		expect(parseLogLine(rendered(false))).toBeUndefined();
	});
});
