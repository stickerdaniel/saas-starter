import { describe, expect, it } from 'bun:test';
import { resolvedVersion, shapeReasons } from './shape-trigger.ts';

const lock = (versions: Record<string, string>) =>
	[
		'{',
		'  "packages": {',
		...Object.entries(versions).map(
			([name, version]) => `    "${name}": ["${name}@${version}", "", {}, "sha512-x"],`
		),
		`    "@sveltejs/kit/vite": ["vite@7.0.0", "", {}, "sha512-y"],`,
		'  }',
		'}'
	].join('\n');

const BASE = lock({ '@sveltejs/kit': '3.4.1', vite: '8.4.1', 'svelte-check': '4.8.0' });

describe('production shape trigger', () => {
	it('reads the top-level resolution of a package, not a nested one', () => {
		expect(resolvedVersion(BASE, 'vite')).toBe('8.4.1');
		expect(resolvedVersion(BASE, '@sveltejs/kit')).toBe('3.4.1');
		expect(resolvedVersion(BASE, '@sentry/sveltekit')).toBeUndefined();
	});

	it('runs when the resolved version of a build-shaping package changes', () => {
		const headLock = lock({ '@sveltejs/kit': '3.4.1', vite: '8.5.0', 'svelte-check': '4.8.0' });
		expect(shapeReasons({ baseLock: BASE, headLock, changedPaths: ['bun.lock'] })).toEqual([
			'vite 8.4.1 -> 8.5.0'
		]);
	});

	it('skips a lockfile change that leaves every build-shaping package alone', () => {
		const headLock = lock({ '@sveltejs/kit': '3.4.1', vite: '8.4.1', 'svelte-check': '4.9.0' });
		expect(shapeReasons({ baseLock: BASE, headLock, changedPaths: ['bun.lock'] })).toEqual([]);
	});

	it.each([
		'infra/package.json',
		'infra/bun.lock',
		'infra/patches/@alchemy.run%2Fcloudflare@2.0.0-beta.88.patch',
		'.github/workflows/deploy-stage.yml'
	])('runs when the pull request changes %s', (path) => {
		expect(shapeReasons({ baseLock: BASE, headLock: BASE, changedPaths: [path] })).toEqual([path]);
	});

	it('skips a change of the deploy tool tests', () => {
		expect(
			shapeReasons({ baseLock: BASE, headLock: BASE, changedPaths: ['infra/cleanup.test.ts'] })
		).toEqual([]);
	});
});
