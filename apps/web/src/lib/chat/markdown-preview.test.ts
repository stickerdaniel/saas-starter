import { describe, expect, it } from 'vitest';
import { markdownPreview } from './markdown-preview';

describe('markdownPreview', () => {
	it.each([
		['You can change this under **Settings**.', 'You can change this under Settings.'],
		[
			'## Plans\n\n- **Free** has 3 messages\n- _Pro_ has more',
			'Plans Free has 3 messages Pro has more'
		],
		[
			'Open [the docs](https://example.com/docs) and run `bun dev`',
			'Open the docs and run bun dev'
		],
		['```ts\nconst a = 1;\n```', 'const a = 1;'],
		['> ~~old~~ *new* ***both***', 'old new both'],
		['```npm run build``` fails with an error', 'npm run build fails with an error'],
		['Define `__init__` first', 'Define __init__ first'],
		['```py\nx = a[0](b)\n```', 'x = a[0](b)'],
		['Look: ![my screen](https://example.com/a.png)', 'Look: my screen'],
		['see [wiki](https://en.wikipedia.org/wiki/A_(b)) now', 'see wiki now'],
		['| Plan | Price |\n| --- | --- |\n| **Pro** | 10 |', 'Plan Price Pro 10'],
		['1. First\n   - Nested\n2. Second', 'First Nested Second'],
		['First line<br>second line', 'First line second line'],
		['> [!NOTE]\n> First\n>\n> Second', 'First Second'],
		['First line\\\nsecond line', 'First line second line']
	])('reads %j as plain text', (markdown, text) => {
		expect(markdownPreview(markdown)).toBe(text);
	});

	it.each([
		'2 * 3 * 4 = 24',
		'my_file_name.txt and __init',
		'#42 is broken',
		'5-3 [draft] (later)',
		'-5 degrees',
		'foo__bar__baz',
		'it costs $5 or $6 per seat',
		'press <Enter> & wait',
		'use [1] or [^2] here',
		'https://example.com/a_b_c',
		':wave: Hi there',
		'$$x + y$$'
	])('keeps %j as written', (text) => {
		expect(markdownPreview(text)).toBe(text);
	});

	it('is empty without a message', () => {
		expect(markdownPreview(undefined)).toBe('');
	});
});
