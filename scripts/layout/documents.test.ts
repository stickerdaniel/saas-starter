import { describe, expect, it } from 'vitest';
import { rewriteLink } from './documents.ts';

const MOVES: Record<string, string> = {
	'docs/features/billing.md': 'docs/features/billing.md',
	'autumn.config.ts': 'packages/backend/autumn.config.ts',
	'src/i18n/en.json': 'packages/product-config/src/i18n/en.json',
	'src/i18n/de.json': 'packages/product-config/src/i18n/de.json',
	'src/lib/split/a.ts': 'apps/web/src/lib/split/a.ts',
	'src/lib/split/b.ts': 'packages/ui/src/split/b.ts',
	'README.md': 'README.md',
	'src/routes/[[lang]]/(auth)/page.svelte': 'apps/web/src/routes/[[lang]]/(auth)/page.svelte'
};
const run = { flatPaths: Object.keys(MOVES) };
const link = (document: string, target: string) =>
	rewriteLink(run, document, target, (flat) => MOVES[flat]);

describe('rewriteLink', () => {
	it('points a link at the destination of its moved file and keeps the anchor', () => {
		expect(link('docs/features/billing.md', '../../autumn.config.ts#plans')).toBe(
			'../../packages/backend/autumn.config.ts#plans'
		);
	});

	it('points a directory link at the one destination of its files', () => {
		expect(link('docs/features/billing.md', '../../src/i18n/')).toBe(
			'../../packages/product-config/src/i18n/'
		);
	});

	it('resolves a percent-encoded target and encodes the rewritten one the same way', () => {
		expect(link('docs/features/billing.md', '../../src/routes/%5B%5Blang%5D%5D/%28auth%29/')).toBe(
			'../../apps/web/src/routes/%5B%5Blang%5D%5D/%28auth%29/'
		);
	});

	it.each([
		['an external URL', 'https://docs.useautumn.com'],
		['an anchor', '#plans'],
		['a file that no flat path names', '../../missing.ts'],
		['a directory whose files land in two workspaces', '../../src/lib/split/'],
		['a link that leaves the checkout', '../../../outside.md']
	])('leaves %s unchanged', (_, target) => {
		expect(link('docs/features/billing.md', target)).toBeUndefined();
	});
});
