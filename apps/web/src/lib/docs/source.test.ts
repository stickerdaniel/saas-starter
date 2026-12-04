import { describe, expect, it } from 'vitest';
import { docsSource } from './source';

const keyed = {
	root: 'docs/',
	markdown: { 'docs/a.md': 'A' },
	assets: { 'docs/assets/b.png': 'B' }
};

describe('docsSource', () => {
	it('keys root-relative glob results by repository path', () => {
		expect(docsSource('docs/', { '/docs/a.md': 'A' }, { '/docs/assets/b.png': 'B' })).toEqual(
			keyed
		);
	});

	it('keys glob results relative to a parent directory by repository path', () => {
		expect(
			docsSource('docs/', { '../../docs/a.md': 'A' }, { '../../docs/assets/b.png': 'B' })
		).toEqual(keyed);
	});
});
