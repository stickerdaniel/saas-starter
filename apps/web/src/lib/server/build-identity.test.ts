// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { GET } from '../../routes/.well-known/e2e-config.json/+server';

const SHA = '2641f7b6c0ffee2641f7b6c0ffee2641f7b6c0ff';
const BACKENDS = {
	convexUrl: 'https://valuable-reindeer-521.eu-west-1.convex.cloud',
	convexSiteUrl: 'https://valuable-reindeer-521.eu-west-1.convex.site'
};

const deployed = vi.hoisted(() => ({
	document: undefined as unknown,
	env: {} as Record<string, unknown>
}));

vi.mock('$app/env', () => ({ version: '2641f7b6c0ffee2641f7b6c0ffee2641f7b6c0ff' }));
vi.mock('$app/env/public', () => ({
	PUBLIC_CONVEX_URL: 'https://valuable-reindeer-521.eu-west-1.convex.cloud',
	PUBLIC_CONVEX_SITE_URL: 'https://valuable-reindeer-521.eu-west-1.convex.site'
}));
vi.mock('./build-document', () => ({
	get buildDocument() {
		return deployed.document;
	}
}));
vi.mock('cloudflare:workers', () => ({
	get env() {
		return deployed.env;
	}
}));

const served = async () => {
	const response = await GET({} as RequestEvent<never, never>);
	return { response, body: await response.json() };
};

beforeEach(() => {
	deployed.document = undefined;
	deployed.env = {};
});

describe('served build identity', () => {
	it('names the compiled build, both backends and the Worker version', async () => {
		const versionId = '04baee83-ecf6-417c-8321-dba0c043c08f';
		deployed.env = {
			CF_VERSION_METADATA: { id: versionId, tag: '', timestamp: '2026-12-05T17:10:36.768Z' }
		};
		const { response, body } = await served();
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(body).toEqual({ sourceSha: SHA, ...BACKENDS, versionId });
	});

	it('names the build and both backends on a target without the binding or a build document', async () => {
		expect((await served()).body).toEqual({ sourceSha: SHA, ...BACKENDS });
	});

	it('adds the build UUID the build document records', async () => {
		const buildUuid = 'af02cb78-33ba-40b7-955e-90c69d6381fb';
		deployed.document = JSON.stringify({ buildUuid, generatedAt: '2026-12-05T17:10:36.768Z' });
		expect((await served()).body).toEqual({ sourceSha: SHA, ...BACKENDS, buildUuid });
	});

	it('leaves out a build UUID that is not one', async () => {
		deployed.document = '{"buildUuid":"build-7"}';
		expect((await served()).body).toEqual({ sourceSha: SHA, ...BACKENDS });
	});
});
