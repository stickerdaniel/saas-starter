import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertLocaleFiles, renderStaticTranslations } from './sync-locale-catalogs';
import {
	renderLanguageCodes,
	renderBrowserTranslations,
	renderErrorTranslations,
	renderWranglerConfig
} from './sync-locales';
import { testExecutable } from './test-executable';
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

	it('rewrites every stale generated file of a private tree through i18n:sync', async () => {
		const tree = fs.mkdtempSync(path.join(tmpdir(), 'i18n-sync-'));
		try {
			const { scripts } = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
			const staleWrangler = 'run_worker_first = []\n';
			const expected = {
				'src/lib/i18n/static-translations.generated.ts': renderStaticTranslations(),
				'src/lib/i18n/language-codes.generated.js': renderLanguageCodes(),
				'src/lib/i18n/browser-translations.generated.ts': renderBrowserTranslations(),
				'src/lib/i18n/error-translations.generated.json': await renderErrorTranslations(),
				'wrangler.toml': renderWranglerConfig(staleWrangler)
			};
			for (const file of [
				'scripts/sync-locale-catalogs.ts',
				'scripts/sync-locales.ts',
				'src/lib/i18n/languages.ts',
				...fs
					.readdirSync(path.resolve('src/i18n'))
					.filter((file) => file.endsWith('.json'))
					.map((file) => `src/i18n/${file}`)
			]) {
				fs.mkdirSync(path.dirname(path.join(tree, file)), { recursive: true });
				fs.copyFileSync(path.resolve(file), path.join(tree, file));
			}
			fs.writeFileSync(
				path.join(tree, 'package.json'),
				JSON.stringify({ scripts: { 'i18n:sync': scripts['i18n:sync'] } })
			);
			for (const file of Object.keys(expected)) {
				fs.writeFileSync(
					path.join(tree, file),
					file === 'wrangler.toml' ? staleWrangler : 'stale\n'
				);
			}

			const result = spawnSync(testExecutable('bun'), ['run', 'i18n:sync'], {
				cwd: tree,
				encoding: 'utf8',
				timeout: 30_000
			});

			expect(result.status, result.stderr).toBe(0);
			expect(
				Object.fromEntries(
					Object.keys(expected).map((file) => [
						file,
						fs.readFileSync(path.join(tree, file), 'utf8')
					])
				)
			).toEqual(expected);
		} finally {
			fs.rmSync(tree, { recursive: true, force: true });
		}
	});

	it('keeps negotiated marketing routes server-rendered across adapters', () => {
		const config = fs.readFileSync(path.resolve('vite.config.ts'), 'utf8');
		expect(marketingPrerender).toBe(false);
		expect(config).not.toContain('PRERENDER_MARKETING_PAGES');
		expect(config).not.toContain('prerenderEntries');
	});
});
