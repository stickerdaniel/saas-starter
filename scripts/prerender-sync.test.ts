import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertLocaleFiles, renderStaticTranslations } from './sync-locale-catalogs';
import {
	renderLanguageCodes,
	renderBrowserTranslations,
	renderErrorTranslations,
	renderWranglerConfig
} from './sync-locales';
import { prerender as marketingPrerender } from '../src/routes/[[lang]]/(marketing)/+layout';

describe('locale-derived configuration', () => {
	it('has exactly one translation file per configured locale', async () => {
		await expect(assertLocaleFiles()).resolves.toBeUndefined();
	});

	it('keeps the Node-compatible language-code registry generated', () => {
		const generated = fs.readFileSync(
			path.resolve('src/lib/i18n/language-codes.generated.js'),
			'utf8'
		);
		expect(generated).toBe(renderLanguageCodes());
	});

	it('keeps the shared static translation registry generated', () => {
		const generated = fs.readFileSync(
			path.resolve('src/lib/i18n/static-translations.generated.ts'),
			'utf8'
		);
		expect(generated).toBe(renderStaticTranslations());
	});

	it('keeps Cloudflare negotiated routes generated', () => {
		const wrangler = fs.readFileSync(path.resolve('wrangler.toml'), 'utf8');
		expect(wrangler).toBe(renderWranglerConfig(wrangler));
	});

	it('keeps the browser translation assets generated', () => {
		const generated = fs.readFileSync(
			path.resolve('src/lib/i18n/browser-translations.generated.ts'),
			'utf8'
		);
		expect(generated).toBe(renderBrowserTranslations());
	});

	it('keeps emergency error messages in sync without full catalogs', async () => {
		const generated = fs.readFileSync(
			path.resolve('src/lib/i18n/error-translations.generated.json'),
			'utf8'
		);
		expect(generated).toBe(await renderErrorTranslations());
	});

	it('keeps negotiated marketing routes server-rendered across adapters', () => {
		const config = fs.readFileSync(path.resolve('vite.config.ts'), 'utf8');
		expect(marketingPrerender).toBe(false);
		expect(config).not.toContain('PRERENDER_MARKETING_PAGES');
		expect(config).not.toContain('prerenderEntries');
	});
});
