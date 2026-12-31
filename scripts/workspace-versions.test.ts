import { describe, expect, it } from 'vitest';
import { versionProblems, type Manifest } from './workspace-versions.ts';

describe('versionProblems', () => {
	it('fails a range and accepts the workspace protocol, an npm alias and a patched entry', () => {
		const manifests = new Map<string, Manifest>([
			[
				'package.json',
				{
					dependencies: { left: '^1.0.0', ui: 'workspace:*', native: 'npm:typescript@7.0.2' },
					patchedDependencies: { 'svelte-streamdown@5.1.1': 'patches/svelte-streamdown.patch' }
				}
			],
			['apps/web/package.json', { optionalDependencies: { right: '~2.0.0' } }]
		]);
		expect(versionProblems(manifests)).toEqual([
			'package.json dependencies left holds ^1.0.0, which is not an exact version',
			'apps/web/package.json optionalDependencies right holds ~2.0.0, which is not an exact version'
		]);
	});

	it('fails two exact pins of one package', () => {
		const manifests = new Map<string, Manifest>([
			['package.json', { devDependencies: { eslint: '10.14.0' } }],
			['apps/web/package.json', { devDependencies: { eslint: '10.13.0' } }]
		]);
		expect(versionProblems(manifests)).toEqual([
			'eslint: 10.14.0 in package.json devDependencies; 10.13.0 in apps/web/package.json devDependencies'
		]);
	});

	it('fails an override that differs from a direct dependency', () => {
		const manifests = new Map<string, Manifest>([
			['package.json', { overrides: { vite: '8.3.8' } }],
			['apps/web/package.json', { devDependencies: { vite: '8.3.9' } }]
		]);
		expect(versionProblems(manifests)).toEqual([
			'vite: 8.3.8 in package.json overrides; 8.3.9 in apps/web/package.json devDependencies'
		]);
	});

	it('names the package and the place of a nested override', () => {
		const manifests = new Map<string, Manifest>([
			[
				'package.json',
				{ overrides: { 'is-odd': { '.': '^3.0.1', 'is-number': '7.0.0' }, vite: '8.3.9' } }
			],
			['apps/web/package.json', { dependencies: { 'is-number': '6.0.0' } }]
		]);
		expect(versionProblems(manifests)).toEqual([
			'package.json overrides["is-odd"] is-odd holds ^3.0.1, which is not an exact version',
			'is-number: 7.0.0 in package.json overrides["is-odd"]; 6.0.0 in apps/web/package.json dependencies'
		]);
	});
});
