import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	loadBuildEnvironment,
	missingBackendWarning,
	resolveBuildSiteOrigin,
	viteBuildMode
} from './build';

describe('resolveBuildSiteOrigin', () => {
	it('uses the local preview origin for a direct build', () => {
		expect(resolveBuildSiteOrigin({})).toBe('http://localhost:4173');
	});

	it('normalizes an explicit frontend origin', () => {
		expect(resolveBuildSiteOrigin({ PUBLIC_SITE_URL: 'https://app.example.com/' })).toBe(
			'https://app.example.com'
		);
	});

	it('accepts the compatible SITE_URL input', () => {
		expect(resolveBuildSiteOrigin({ SITE_URL: 'https://app.example.com/' })).toBe(
			'https://app.example.com'
		);
	});

	it('rejects conflicting frontend origins', () => {
		expect(() =>
			resolveBuildSiteOrigin({
				PUBLIC_SITE_URL: 'https://one.example.com',
				SITE_URL: 'https://two.example.com'
			})
		).toThrow(/conflicts with SITE_URL/);
	});

	it('requires an explicit origin for a self-hosted build', () => {
		expect(() => resolveBuildSiteOrigin({ NODE_ADAPTER: '1' })).toThrow(
			/PUBLIC_SITE_URL is required/
		);
	});

	it.each([
		{ args: [], expected: 'production' },
		{ args: ['--mode', 'staging'], expected: 'staging' },
		{ args: ['-m', 'staging'], expected: 'staging' },
		{ args: ['-m=staging'], expected: 'staging' },
		{ args: ['--mode', 'staging', '--mode=production'], expected: 'production' },
		{ args: ['-m', 'staging', '--mode', 'production'], expected: 'production' },
		{ args: ['--mode=preview'], expected: 'preview' }
	])('reads the Vite mode from $args', ({ args, expected }) => {
		expect(viteBuildMode(args)).toBe(expected);
	});

	it('loads the selected mode environment before resolving the origin', () => {
		const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'site-build-env-'));
		const savedPublicOrigin = process.env.PUBLIC_SITE_URL;
		const savedCompatibleOrigin = process.env.SITE_URL;
		delete process.env.PUBLIC_SITE_URL;
		delete process.env.SITE_URL;
		try {
			fs.writeFileSync(
				path.join(directory, '.env.staging'),
				'PUBLIC_SITE_URL=https://staging.example.com\n'
			);
			expect(loadBuildEnvironment(['--mode', 'staging'], {}, directory).PUBLIC_SITE_URL).toBe(
				'https://staging.example.com'
			);
			expect(
				loadBuildEnvironment(
					['--mode', 'staging'],
					{ PUBLIC_SITE_URL: 'https://process.example.com' },
					directory
				).PUBLIC_SITE_URL
			).toBe('https://process.example.com');
		} finally {
			if (savedPublicOrigin === undefined) delete process.env.PUBLIC_SITE_URL;
			else process.env.PUBLIC_SITE_URL = savedPublicOrigin;
			if (savedCompatibleOrigin === undefined) delete process.env.SITE_URL;
			else process.env.SITE_URL = savedCompatibleOrigin;
			fs.rmSync(directory, { recursive: true, force: true });
		}
	});
});

describe('missingBackendWarning', () => {
	const PUBLIC_CONVEX_URL = 'https://example.convex.cloud';
	const PUBLIC_CONVEX_SITE_URL = 'https://example.convex.site';

	it.each([
		{ env: {}, names: 'PUBLIC_CONVEX_URL, PUBLIC_CONVEX_SITE_URL' },
		{ env: { PUBLIC_CONVEX_SITE_URL }, names: 'PUBLIC_CONVEX_URL' },
		{ env: { PUBLIC_CONVEX_URL }, names: 'PUBLIC_CONVEX_SITE_URL' }
	])('names $names and the recipe for a local build', ({ env, names }) => {
		const warning = missingBackendWarning(env);
		expect(warning).toContain(`Not set: ${names}.`);
		expect(warning).toContain('apps/web/.env.local');
		expect(warning).toContain('docs/development.md, "Local Production Build"');
	});

	it.each([{ PUBLIC_CONVEX_URL, PUBLIC_CONVEX_SITE_URL }, { CI: 'true' }])(
		'stays silent for %o',
		(env) => {
			expect(missingBackendWarning(env)).toBeUndefined();
		}
	);
});

describe('container app revision', () => {
	it.each([{ APP_BUILD_SHA: 'container-revision', expected: 'container-revision' }])(
		'emits the revision $expected as the app version',
		({ expected, ...env }) => {
			const result = spawnSync(
				'bun',
				[
					'-e',
					"const { appVersion } = await import('./scripts/app-version.ts'); process.stdout.write(appVersion());"
				],
				{ encoding: 'utf8', env: { ...process.env, ...env }, timeout: 30_000 }
			);
			expect(result.status, result.stderr).toBe(0);
			expect(result.stdout).toBe(expected);
		}
	);
});
