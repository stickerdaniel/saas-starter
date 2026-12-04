import { describe, expect, it } from 'vitest';
import { documentLinks, linkDestinations, rewriteLink } from './documents.ts';

const MOVES: Record<string, string | null> = {
	'docs/features/billing.md': 'docs/features/billing.md',
	'autumn.config.ts': 'packages/backend/autumn.config.ts',
	'src/i18n/en.json': 'packages/product-config/src/i18n/en.json',
	'src/i18n/de.json': 'packages/product-config/src/i18n/de.json',
	'src/lib/split/a.ts': 'apps/web/src/lib/split/a.ts',
	'src/lib/split/b.ts': 'packages/ui/src/split/b.ts',
	'src/old.ts': null,
	'src/gone/a.ts': null,
	'src/gone/b.ts': null,
	'README.md': 'README.md',
	'src/routes/[[lang]]/(auth)/page.svelte': 'apps/web/src/routes/[[lang]]/(auth)/page.svelte',
	'docs/guide.md': 'docs/guide.md',
	'src/routes/l6-r3#fragment.ts': 'apps/web/src/routes/l6-r3#fragment.ts',
	'src/a%b?.ts': 'apps/web/src/a%b?.ts',
	'src/routes/l6-r4-query.ts': 'apps/web/src/routes/l6-r4-query.ts',
	'docs/l6-r5_scheme:x.ts': 'apps/web/docs/l6-r5_scheme:x.ts'
};
const run = { flatPaths: Object.keys(MOVES) };
const link = (document: string, target: string) =>
	rewriteLink(run, document, target, (flat) => MOVES[flat]);

const destinations = (text: string) =>
	linkDestinations(text).map(({ target, angle }) => [target, angle]);

describe('linkDestinations', () => {
	it.each([
		['an inline link', '[a](../x.ts)\n', [['../x.ts', false]]],
		[
			'an inline link over a line break',
			'[e](\n  ../next-line.ts\n)\n',
			[['../next-line.ts', false]]
		],
		[
			'a destination with balanced parentheses and a title',
			"[c](../routes/(auth)/page.svelte 'T')\n",
			[['../routes/(auth)/page.svelte', false]]
		],
		['an image with a title', '![d](../img.png (T))\n', [['../img.png', false]]],
		[
			'an image inside a link',
			'[![i](../i.png)](../x.ts)\n',
			[
				['../x.ts', false],
				['../i.png', false]
			]
		],
		['a destination in angle brackets', '[b](<../my file.ts> "T")\n', [['../my file.ts', true]]],
		['a backslash escape', '[e](../src/\\(x\\).ts)\n', [['../src/\\(x\\).ts', false]]],
		['a percent encoding', '[p](../my%20file.ts)\n', [['../my%20file.ts', false]]],
		['link text with a code span and a bracket', '[`a]`](../x.ts)\n', [['../x.ts', false]]],
		[
			'a destination that runs into a title',
			'[l](../a.ts"no-space")\n',
			[['../a.ts"no-space"', false]]
		],
		[
			'reference definitions and their full, collapsed and shortcut uses',
			[
				'[full][f] [g][] [h]',
				'',
				'[f]: <../autumn.config.ts>',
				'[g]: ../autumn.config.ts "Title"',
				'[h]:',
				'  ../defined-below.ts',
				''
			].join('\n'),
			[
				['../autumn.config.ts', true],
				['../autumn.config.ts', false],
				['../defined-below.ts', false]
			]
		],
		[
			'links in a list, a one-line quote and a table',
			'- [a](../a.ts)\n\n> [q](../q.ts)\n\n| [t](../t.ts) |\n| --- |\n| [u](../u.ts) |\n',
			[
				['../a.ts', false],
				['../q.ts', false],
				['../t.ts', false],
				['../u.ts', false]
			]
		],
		['an autolink', '<https://example.com/x> and https://example.com/y\n', []],
		['an empty destination', '[k]()\n', []],
		['an unbalanced destination', '[i](../unbalanced(.ts)\n', []],
		['a fenced code block', '```md\n[sample](../src/lib/)\n```\n', []],
		['an indented code block', 'Example:\n\n    [sample](../src/lib/)\n', []],
		['a code span', 'Write `[sample](../src/lib/)` for a link.\n', []],
		['an HTML block', '<div>\n[sample](../src/lib/)\n</div>\n', []],
		['a definition that would interrupt a paragraph', 'Text\n[f]: ../x.ts\n', []]
	])('reads %s', (_, text, expected) => {
		expect(destinations(text)).toEqual(expected);
		expect(documentLinks(text).unread).toEqual([]);
	});

	it('names a destination whose end the parse and the CommonMark text disagree on', () => {
		expect(documentLinks('[a](../x\u007f.ts)\n')).toEqual({
			destinations: [],
			unread: [{ start: 0, href: '../x\u007f.ts' }]
		});
	});

	it('reads no link of a text the parse changes, such as one with CRLF line ends, and names each', () => {
		expect(documentLinks('Intro.\r\n\r\n[a](../x.ts)\r\n')).toEqual({
			destinations: [],
			unread: [{ start: 10, href: '../x.ts' }]
		});
	});

	it('names a link it cannot place in the text with its parsed destination and leaves it out', () => {
		const text = 'Intro.\n\n> See\n> [q](../q\\#x.ts) here.\n';
		expect(documentLinks(text)).toEqual({
			destinations: [],
			unread: [{ start: 16, href: '../q#x.ts' }]
		});
	});
});

describe('rewriteLink', () => {
	it('points a link at the destination of its moved file and keeps the anchor', () => {
		expect(link('docs/features/billing.md', '../../autumn.config.ts#plans')).toEqual({
			to: '../../packages/backend/autumn.config.ts#plans'
		});
	});

	it('points a directory link, with or without its slash, at the one destination of its files', () => {
		expect(link('docs/features/billing.md', '../../src/i18n/')).toEqual({
			to: '../../packages/product-config/src/i18n/'
		});
		expect(link('docs/features/billing.md', '../../src/i18n#en')).toEqual({
			to: '../../packages/product-config/src/i18n#en'
		});
	});

	it('resolves a percent-encoded or escaped target and encodes the rewritten one', () => {
		const moved = { to: '../../apps/web/src/routes/%5B%5Blang%5D%5D/%28auth%29/' };
		expect(
			link('docs/features/billing.md', '../../src/routes/%5B%5Blang%5D%5D/%28auth%29/')
		).toEqual(moved);
		expect(link('docs/features/billing.md', '../../src/routes/\\[\\[lang]]/(auth)/')).toEqual(
			moved
		);
	});

	it.each([
		['a path alone', '../src/routes/l6-r4-query.ts', '../apps/web/src/routes/l6-r4-query.ts'],
		[
			'a path with a query',
			'../src/routes/l6-r4-query.ts?mode=view',
			'../apps/web/src/routes/l6-r4-query.ts?mode=view'
		],
		[
			'a path with a fragment',
			'../src/routes/l6-r4-query.ts#top',
			'../apps/web/src/routes/l6-r4-query.ts#top'
		],
		[
			'a path with a query and a fragment',
			'../src/routes/l6-r4-query.ts?mode=view#top',
			'../apps/web/src/routes/l6-r4-query.ts?mode=view#top'
		],
		[
			'a query that holds a question mark and an escaped hash, written back as read',
			'../src/routes/l6-r4-query.ts?a=b?c\\#d',
			'../apps/web/src/routes/l6-r4-query.ts?a=b?c\\#d'
		],
		[
			'an escaped question mark, which CommonMark reads as the start of a query',
			'../src/routes/l6-r4-query.ts\\?raw',
			'../apps/web/src/routes/l6-r4-query.ts\\?raw'
		],
		[
			'a percent-encoded hash of a file name',
			'../src/routes/l6-r3%23fragment.ts',
			'../apps/web/src/routes/l6-r3%23fragment.ts'
		],
		[
			'a percent-encoded hash of a file name with a query and a fragment',
			'../src/routes/l6-r3%23fragment.ts?x#top',
			'../apps/web/src/routes/l6-r3%23fragment.ts?x#top'
		],
		[
			'a percent sign and a question mark of a file name',
			'../src/a%25b%3F.ts',
			'../apps/web/src/a%25b%3F.ts'
		],
		['a ./ segment', './../src/routes/l6-r4-query.ts', '../apps/web/src/routes/l6-r4-query.ts'],
		[
			'a ../ segment inside the path',
			'../src/lib/../routes/l6-r4-query.ts',
			'../apps/web/src/routes/l6-r4-query.ts'
		],
		['a trailing /. of a directory', '../src/i18n/.', '../packages/product-config/src/i18n/'],
		[
			'a directory with a query',
			'../src/i18n/?lang=en',
			'../packages/product-config/src/i18n/?lang=en'
		],
		[
			'a first segment whose colon follows no scheme',
			'l6-r5_scheme:x.ts',
			'../apps/web/docs/l6-r5_scheme:x.ts'
		],
		[
			'a path with a character reference in its query',
			'../src/routes/l6-r4-query.ts?a=1&amp;b=2',
			'../apps/web/src/routes/l6-r4-query.ts?a=1&amp;b=2'
		]
	])('rewrites the path of %s and keeps the rest', (_, target, to) => {
		expect(link('docs/guide.md', target)).toEqual({ to });
	});

	it.each([
		['a scheme', 'README.md', 'mailto:team@example.com'],
		['a scheme before a moved path', 'README.md', 'file:src/routes/l6-r4-query.ts'],
		[
			'a URL with a scheme and a host',
			'README.md',
			'https://example.com/src/routes/l6-r4-query.ts'
		],
		['a network-path reference', 'README.md', '//example.com/src/routes/l6-r4-query.ts'],
		['an absolute path', 'README.md', '/src/routes/l6-r4-query.ts'],
		['an empty path with a query in a split directory', 'src/lib/split/AGENTS.md', '?raw'],
		['an empty path with a fragment in a split directory', 'src/lib/split/AGENTS.md', '#top'],
		[
			'an escaped hash, which CommonMark reads as the start of a fragment',
			'docs/guide.md',
			'../src/routes/l6-r3\\#fragment.ts'
		]
	])('leaves %s, which names no path the move touches', (_, document, target) => {
		expect(link(document, target)).toBeUndefined();
	});

	it.each([
		['a file the move deletes', '../../src/old.ts', 'src/old.ts, which the move deletes'],
		['a directory the move deletes', '../../src/gone', 'src/gone/, which the move deletes'],
		[
			'a directory whose files land in two workspaces',
			'../../src/lib/split/',
			'src/lib/split/, which the move splits'
		],
		[
			'the same without its slash',
			'../../src/lib/split#a',
			'src/lib/split/, which the move splits'
		],
		['the same with a query', '../../src/lib/split/?x=1', 'src/lib/split/, which the move splits'],
		[
			'a backslash in the path, which a browser reads as a slash',
			'../../src/routes\\\\l6-r4-query.ts',
			'../../src/routes\\l6-r4-query.ts, whose backslash a browser reads as a slash'
		],
		[
			'a deleted file with a query and a fragment',
			'../../src/old.ts?x#y',
			'src/old.ts, which the move deletes'
		],
		...['&#46;', '&#x2E;', '&period;'].map((reference) => [
			`the character reference ${reference} in a moved path`,
			`../../src/routes/l6-r4-query${reference}ts?x#top`,
			`../../src/routes/l6-r4-query${reference}ts?x#top, whose character reference CommonMark decodes before the path is read`
		]),
		[
			'a character reference that spells the hash of a file name',
			'../../src/routes/l6-r3&#35;fragment.ts',
			'../../src/routes/l6-r3&#35;fragment.ts, whose character reference CommonMark decodes before the path is read'
		],
		[
			'a character reference in a fragment',
			'../../src/routes/l6-r4-query.ts#a&amp;b',
			'../../src/routes/l6-r4-query.ts#a&amp;b, whose character reference CommonMark decodes before the path is read'
		]
	])('stops on %s', (_, target, stop) => {
		expect(link('docs/features/billing.md', target)).toEqual({ stop });
	});

	it.each([
		['an external URL', 'https://docs.useautumn.com'],
		['an anchor', '#plans'],
		['a file that no flat path names', '../../missing.ts'],
		['a file that stays in place', './billing.md#top'],
		['a malformed escape', '../../autumn%zz.ts'],
		['a link that leaves the checkout', '../../../outside.md']
	])('leaves %s unchanged', (_, target) => {
		expect(link('docs/features/billing.md', target)).toBeUndefined();
	});
});
