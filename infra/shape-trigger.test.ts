import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'bun:test';
import { REPO_ROOT } from './app.ts';
import { resolvedVersion, selfhostReasons, shapeReasons } from './shape-trigger.ts';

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

describe('self-hosted web trigger', () => {
	const selects = (changed: string) =>
		selfhostReasons({ baseLock: BASE, headLock: BASE, changedPaths: [changed] }).length > 0;

	it.each([
		'docker/node.Dockerfile',
		'infra/stage.ts',
		'apps/web/scripts/validate-convex-env.ts',
		'.github/actions/deploy-stage/action.yml',
		'.github/workflows/selfhost-rehearsal.yml'
	])('runs when the pull request changes %s', (changed) => {
		expect(selects(changed)).toBe(true);
	});

	it('runs when the Node adapter changes', () => {
		const headLock = lock({
			'@sveltejs/kit': '3.4.1',
			vite: '8.4.1',
			'svelte-check': '4.8.0',
			'@sveltejs/adapter-node': '6.0.0'
		});
		expect(selfhostReasons({ baseLock: BASE, headLock, changedPaths: ['bun.lock'] })).toEqual([
			'@sveltejs/adapter-node absent -> 6.0.0'
		]);
	});

	it('skips a change of the docs', () => {
		expect(selects('docs/deployment/self-hosted.md')).toBe(false);
	});

	it('runs for every file the release gates import', () => {
		const reached = new Set<string>();
		const visit = (file: string) => {
			if (reached.has(file)) return;
			reached.add(file);
			const source = readFileSync(path.join(REPO_ROOT, file), 'utf8');
			for (const [, specifier] of source.matchAll(/from '(\.{1,2}\/[^']+)'/g)) {
				const target = path.join(path.dirname(file), specifier ?? '');
				visit(existsSync(path.join(REPO_ROOT, target)) ? target : `${target}.ts`);
			}
		};
		visit('apps/web/scripts/release/prepare.ts');
		visit('apps/web/scripts/release/after-push.ts');
		expect(reached.size).toBeGreaterThan(5);
		expect([...reached].filter((file) => !selects(file))).toEqual([]);
	});
});
