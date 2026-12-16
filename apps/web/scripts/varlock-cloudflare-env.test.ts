import { describe, expect, it } from 'vitest';
import { isCloudflareBuild, isPreviewBuild } from './build-target';

/**
 * On Cloudflare the worker gets its env from the __VARLOCK_ENV binding that the deploy stack
 * uploads; nothing is embedded in the SSR bundle. vite.config.ts injects the loader that reads
 * the binding whenever `isCloudflareBuild()` holds, so a stack build without it would ship a
 * worker with no env, and a Node build with it would never read its host environment.
 */
describe('varlock Cloudflare env delivery', () => {
	it.each([
		[{ CLOUDFLARE_BUILD: 'production' }, true],
		[{ CLOUDFLARE_BUILD: 'preview', NODE_ADAPTER: '1' }, true],
		[{ CLOUDFLARE_BUILD: '' }, false],
		[{ NODE_ADAPTER: '1' }, false],
		[{}, false]
	] as const)('%o selects the Cloudflare loader: %s', (env, cloudflare) => {
		expect(isCloudflareBuild(env)).toBe(cloudflare);
	});

	it.each([
		[{}, false],
		[{ CLOUDFLARE_BUILD: 'preview' }, true],
		[{ CLOUDFLARE_BUILD: 'production' }, false]
	] as const)('%o builds a preview: %s', (env, preview) => {
		expect(isPreviewBuild(env)).toBe(preview);
	});

	it('rejects an unknown CLOUDFLARE_BUILD', () => {
		expect(() => isCloudflareBuild({ CLOUDFLARE_BUILD: 'staging' })).toThrow(
			/production or preview/
		);
	});
});
