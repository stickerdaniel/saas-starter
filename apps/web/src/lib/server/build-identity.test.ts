// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { GET } from '../../routes/.well-known/e2e-config.json/+server';
import { buildIdentity } from './build-identity';

const SHA = '2641f7b6c0ffee2641f7b6c0ffee2641f7b6c0ff';
const BACKENDS = {
	convexUrl: 'https://valuable-reindeer-521.eu-west-1.convex.cloud',
	convexSiteUrl: 'https://valuable-reindeer-521.eu-west-1.convex.site'
};

vi.mock('$app/env', () => ({ version: '2641f7b6c0ffee2641f7b6c0ffee2641f7b6c0ff' }));
vi.mock('$app/env/public', () => ({
	PUBLIC_CONVEX_URL: 'https://valuable-reindeer-521.eu-west-1.convex.cloud',
	PUBLIC_CONVEX_SITE_URL: 'https://valuable-reindeer-521.eu-west-1.convex.site'
}));

const served = async (platform: Pick<App.Platform, 'env'> | undefined) => {
	const response = await GET({ platform } as RequestEvent<never, never>);
	return { response, body: await response.json() };
};

describe('served build identity', () => {
	it('names the compiled build, both backends and the Worker version', async () => {
		const versionId = '9b1d2c3e-4f50-4a61-8b72-9c83d94ea5fb';
		const { response, body } = await served({
			env: { CF_VERSION_METADATA: { id: versionId, tag: '', timestamp: '2026-12-06T00:00:00Z' } }
		});
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(body).toEqual({ sourceSha: SHA, ...BACKENDS, versionId });
	});

	it('names the build and both backends on a target without the binding', async () => {
		expect((await served(undefined)).body).toEqual({ sourceSha: SHA, ...BACKENDS });
	});

	it('adds the build UUID the build document records', () => {
		const buildUuid = 'af02cb78-33ba-40b7-955e-90c69d6381fb';
		const compiled = { sourceSha: SHA, ...BACKENDS };
		expect(
			buildIdentity({ ...compiled, document: JSON.stringify({ buildUuid }) }, undefined)
		).toMatchObject({ buildUuid });
		expect(
			buildIdentity({ ...compiled, document: '{"buildUuid":"build-7"}' }, undefined).buildUuid
		).toBeUndefined();
	});
});
