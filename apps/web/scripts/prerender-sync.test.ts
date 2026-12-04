import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
	assertLocaleFiles,
	renderStaticTranslations
} from '@repo/product-config/testing/scripts/sync-locales.ts';
import {
	renderLanguageCodes,
	renderBrowserTranslations,
	renderErrorTranslations,
	renderWranglerConfig
} from './sync-locales';
import { testExecutable } from '@repo/tooling/testing/src/test-executable.ts';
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
			fileURLToPath(
				import.meta.resolve('@repo/product-config/src/i18n/static-translations.generated.ts')
			),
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
			const config = path.dirname(
				fileURLToPath(import.meta.resolve('@repo/product-config/testing/package.json'))
			);
			const manifest = fileURLToPath(import.meta.resolve('@repo/tooling/src/catalog-manifest.ts'));
			const staleWrangler = 'run_worker_first = []\n';
			const expected = {
				'packages/product-config/src/i18n/static-translations.generated.ts':
					renderStaticTranslations(),
				'apps/web/src/lib/i18n/language-codes.generated.js': renderLanguageCodes(),
				'apps/web/src/lib/i18n/browser-translations.generated.ts': renderBrowserTranslations(),
				'apps/web/src/lib/i18n/error-translations.generated.json': await renderErrorTranslations(),
				'apps/web/wrangler.toml': renderWranglerConfig(staleWrangler)
			};
			const copies: Array<readonly [string, string]> = [
				[path.resolve('scripts/sync-locales.ts'), 'apps/web/scripts/sync-locales.ts'],
				[path.join(config, 'package.json'), 'packages/product-config/package.json'],
				[
					path.join(config, 'scripts/sync-locales.ts'),
					'packages/product-config/scripts/sync-locales.ts'
				],
				...fs
					.readdirSync(path.join(config, 'src/i18n'))
					.filter((file) => file.endsWith('.json') || file === 'languages.ts')
					.map(
						(file) =>
							[
								path.join(config, 'src/i18n', file),
								`packages/product-config/src/i18n/${file}`
							] as const
					),
				[manifest, 'packages/tooling/src/catalog-manifest.ts']
			];
			for (const [from, to] of copies) {
				fs.mkdirSync(path.dirname(path.join(tree, to)), { recursive: true });
				fs.copyFileSync(from, path.join(tree, to));
			}
			const write = (file: string, value: unknown) =>
				fs.writeFileSync(path.join(tree, file), `${JSON.stringify(value)}\n`);
			write('package.json', { private: true, workspaces: ['apps/*', 'packages/*'] });
			write('apps/web/package.json', {
				name: '@repo/web',
				scripts: { 'i18n:sync': scripts['i18n:sync'] }
			});
			write('packages/tooling/package.json', {
				name: '@repo/tooling',
				exports: { './src/catalog-manifest.ts': './src/catalog-manifest.ts' }
			});
			for (const name of ['product-config', 'tooling']) {
				fs.mkdirSync(path.join(tree, 'node_modules/@repo'), { recursive: true });
				fs.symlinkSync(
					path.join(tree, 'packages', name),
					path.join(tree, 'node_modules/@repo', name),
					'junction'
				);
			}
			for (const file of Object.keys(expected)) {
				fs.mkdirSync(path.dirname(path.join(tree, file)), { recursive: true });
				fs.writeFileSync(
					path.join(tree, file),
					file.endsWith('wrangler.toml') ? staleWrangler : 'stale\n'
				);
			}

			const result = spawnSync(testExecutable('bun'), ['run', 'i18n:sync'], {
				cwd: path.join(tree, 'apps/web'),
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
