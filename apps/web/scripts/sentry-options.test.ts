// @vitest-environment node
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildMap, type StageEnvInput } from './release/deploy-env';
import { stackInput } from './release/stack-inputs';
import { sentrySvelteKitOptions } from './sentry-options';

const SHA = 'a'.repeat(40);

const UPLOAD = {
	PUBLIC_SENTRY_DSN: 'https://public@sentry.example/1',
	SENTRY_AUTH_TOKEN: 'sentry-token-sentinel',
	SENTRY_ORG: 'org',
	SENTRY_PROJECT: 'project'
};

const WORKERS_BUILDS = { WORKERS_CI: '1', WORKERS_CI_BRANCH: 'main', ...UPLOAD };

const stage = (build: StageEnvInput['build']): StageEnvInput => ({
	build,
	origin: 'https://app.example.test',
	sha: SHA,
	convex: { url: 'https://stage.convex.cloud', siteUrl: 'https://stage.convex.site' }
});

const uploadedFrom = (env: Record<string, string>, files: readonly string[]) => {
	const assets = sentrySvelteKitOptions(env, SHA).sourcemaps?.assets;
	return assets === undefined ? undefined : files.filter((file) => path.matchesGlob(file, assets));
};

const BUILD_OUTPUT = [
	'.svelte-kit/output/client/_app/immutable/entry/start.BX1.js',
	'.svelte-kit/output/client/_app/immutable/chunks/worker.C2.mjs',
	'.svelte-kit/output/client/_app/immutable/entry/start.BX1.js.map',
	'.svelte-kit/output/client/_app/immutable/assets/app.D3.css',
	'.svelte-kit/output/server/index.js',
	'.svelte-kit/output/server/chunks/hooks.server.js',
	'.svelte-kit/cloudflare/_worker.js',
	'dist/server/index.js'
];

describe('Sentry options', () => {
	it('keeps the Workers Builds options free of an upload glob', () => {
		expect(sentrySvelteKitOptions(WORKERS_BUILDS, SHA)).toStrictEqual({
			autoUploadSourceMaps: true,
			release: { name: SHA },
			telemetry: false
		});
	});

	it('uploads only the browser output of a deploy stack build', () => {
		expect(uploadedFrom({ ...UPLOAD, ...buildMap(stage('production')) }, BUILD_OUTPUT)).toEqual([
			'.svelte-kit/output/client/_app/immutable/entry/start.BX1.js',
			'.svelte-kit/output/client/_app/immutable/chunks/worker.C2.mjs'
		]);
		expect(uploadedFrom(WORKERS_BUILDS, BUILD_OUTPUT)).toBeUndefined();
	});

	it.each(['production', 'preview'] as const)(
		'scopes the upload of every %s build the deploy stack hands its build',
		(build) => {
			const input = { build, origin: 'https://app.example.test', sha: SHA };
			const env = buildMap(input);
			expect(
				stackInput(['build', '--build', build, '--origin', input.origin, '--sha', SHA], {})
			).toEqual(env);
			expect(sentrySvelteKitOptions(env, SHA).sourcemaps).toBeDefined();
		}
	);
});
