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
		['> ~~old~~ *new* ***both***', 'old new both']
	])('reads %j as plain text', (markdown, text) => {
		expect(markdownPreview(markdown)).toBe(text);
	});

	it.each([
		'2 * 3 * 4 = 24',
		'my_file_name.txt and __init',
		'#42 is broken',
		'5-3 [draft] (later)',
		'-5 degrees'
	])('keeps %j as written', (text) => {
		expect(markdownPreview(text)).toBe(text);
	});

	it('is empty without a message', () => {
		expect(markdownPreview(undefined)).toBe('');
	});
});
