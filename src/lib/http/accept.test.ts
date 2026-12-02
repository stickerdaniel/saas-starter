import { describe, expect, it } from 'vitest';
import { MARKDOWN_ACCEPT_FIXTURES } from './accept.fixtures';
import { prefersMarkdownHeader } from './accept';

describe('Markdown representation selection', () => {
	it.each(MARKDOWN_ACCEPT_FIXTURES)('selects $value as $expected', ({ value, expected }) => {
		expect(prefersMarkdownHeader(value)).toBe(expected);
	});

	it.each([
		{ value: 'text/markdown, text/html, */*', expected: true },
		{ value: 'text/markdown, text/html;q=0.9, */*;q=0.8', expected: true },
		{ value: 'text/markdown, text/html', expected: true },
		{ value: 'text/html, text/markdown', expected: false },
		{ value: 'text/markdown, */*', expected: true },
		{ value: '*/*, text/markdown', expected: false },
		{ value: 'text/markdown, text/*', expected: true },
		{ value: 'text/*, text/markdown', expected: false },
		{ value: '*/*, text/html', expected: false },
		{ value: 'text/*, text/html', expected: false },
		{ value: '*/*, text/html, text/markdown;charset=iso-8859-1', expected: false },
		{ value: 'text/html;q=0, text/markdown', expected: true },
		{ value: 'text/markdown;q=0, text/html;q=0', expected: false }
	])('breaks an equal quality tie for $value as $expected', ({ value, expected }) => {
		expect(prefersMarkdownHeader(value)).toBe(expected);
	});
});
