import { describe, expect, it } from 'vitest';
import { entryExports } from './knip-surface.ts';

const MANIFEST = {
	exports: {
		'./src/a.ts': './src/a.ts',
		'./tokens.css': { style: './src/tokens.css', default: './src/tokens.css' },
		'./package.json': './package.json'
	}
};

describe('entryExports', () => {
	it('names each exported file, of a string or a condition map, that an entry glob matches', () => {
		expect(entryExports(MANIFEST, { entry: ['src/a.ts', 'src/*.css'] })).toEqual([
			'src/a.ts',
			'src/tokens.css',
			'src/tokens.css'
		]);
		expect(entryExports(MANIFEST, { entry: 'src/a.ts' })).toEqual(['src/a.ts']);
	});

	it('names none for a negated glob, an unrelated glob and a section without entries', () => {
		expect(entryExports(MANIFEST, { entry: ['!src/a.ts', 'scripts/**'] })).toEqual([]);
		expect(entryExports(MANIFEST, undefined)).toEqual([]);
	});
});
