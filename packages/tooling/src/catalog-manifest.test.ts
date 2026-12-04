import { describe, expect, it } from 'vitest';
import { renderManifest } from './catalog-manifest.ts';

describe('renderManifest', () => {
	it('exports each listed catalog, drops a catalog no longer listed and keeps every other entry', () => {
		const current = JSON.stringify({
			name: '@repo/product-config',
			exports: {
				'./testing/package.json': './package.json',
				'./src/i18n/fr.json': './src/i18n/fr.json',
				'./src/i18n/languages.ts': './src/i18n/languages.ts',
				'./src/config/site.ts': './src/config/site.ts'
			},
			scripts: { check: 'tsc' }
		});

		const rendered = renderManifest(current, ['en', 'de']);

		expect(rendered.endsWith('}\n')).toBe(true);
		expect(JSON.parse(rendered)).toEqual({
			name: '@repo/product-config',
			exports: {
				'./src/config/site.ts': './src/config/site.ts',
				'./src/i18n/de.json': './src/i18n/de.json',
				'./src/i18n/en.json': './src/i18n/en.json',
				'./src/i18n/languages.ts': './src/i18n/languages.ts',
				'./testing/package.json': './package.json'
			},
			scripts: { check: 'tsc' }
		});
		expect(Object.keys(JSON.parse(rendered).exports)).toEqual([
			'./src/config/site.ts',
			'./src/i18n/de.json',
			'./src/i18n/en.json',
			'./src/i18n/languages.ts',
			'./testing/package.json'
		]);
	});
});
