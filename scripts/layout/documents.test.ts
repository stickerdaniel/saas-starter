import { describe, expect, it } from 'vitest';
import { linkDestinations, rewriteLink } from './documents.ts';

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
	'src/routes/[[lang]]/(auth)/page.svelte': 'apps/web/src/routes/[[lang]]/(auth)/page.svelte'
};
const run = { flatPaths: Object.keys(MOVES) };
const link = (document: string, target: string) =>
	rewriteLink(run, document, target, (flat) => MOVES[flat]);

describe('linkDestinations', () => {
	it('reads every CommonMark destination form and no text that is not one', () => {
		const text = [
			'[a](../x.ts) [b](<../my file.ts> "T") [c](../routes/(auth)/page.svelte \'T\')',
			'![d](../img.png (T)) [e](',
			'  ../next-line.ts',
			')',
			'[f]: <../autumn.config.ts>',
			'[g]: ../autumn.config.ts "Title"',
			'[h]:',
			'  ../defined-below.ts',
			'[i](../unbalanced(.ts) [j](https://example.com) [k]() [l](../a.ts"no-space")'
		].join('\n');
		expect(linkDestinations(text).map(({ target, angle }) => [target, angle])).toEqual([
			['../x.ts', false],
			['../my file.ts', true],
			['../routes/(auth)/page.svelte', false],
			['../img.png', false],
			['../next-line.ts', false],
			['../autumn.config.ts', true],
			['../autumn.config.ts', false],
			['../defined-below.ts', false],
			['https://example.com', false],
			['../a.ts"no-space"', false]
		]);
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
		['a file the move deletes', '../../src/old.ts', 'src/old.ts, which the move deletes'],
		['a directory the move deletes', '../../src/gone', 'src/gone/, which the move deletes'],
		[
			'a directory whose files land in two workspaces',
			'../../src/lib/split/',
			'src/lib/split/, which the move splits'
		],
		['the same without its slash', '../../src/lib/split#a', 'src/lib/split/, which the move splits']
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
