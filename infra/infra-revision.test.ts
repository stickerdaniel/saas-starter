import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'bun:test';
import { REPO_ROOT } from './app.ts';
import { guardInfrastructure, infraRevision, infraSpec, type EngineHas } from './infra-revision.ts';
import { PRODUCT, type Product } from './product.ts';
import { resolveStage } from './stage.ts';
import { netProps, proxyProps, volumeProps, webImageTag } from './targets/docker.ts';

const SELF_HOSTED_WEB: Product = {
	...PRODUCT,
	hosting: { ...PRODUCT.hosting, production: { web: 'docker', backend: 'cloud' } }
};

const ENV = {
	DEPLOY_DOCKER_ENDPOINT: 'host=ssh://deploy@one.example.test',
	DEPLOY_ORIGIN: 'http://127.0.0.1:8088',
	SITE_URL: 'https://app.example.test',
	CONVEX_PROJECT_ID: '7',
	WORKERS_SUBDOMAIN: 'zone'
};

const origin = (_kind: string, platformUrl: string) => platformUrl;
const stage = (name: string, env: NodeJS.ProcessEnv = ENV, product = SELF_HOSTED_WEB) =>
	resolveStage(name, env, origin, product);
const pinnedRevision = infraRevision(infraSpec(stage('prod'), SELF_HOSTED_WEB));
const everything: EngineHas = () => true;
const pinned = { ...ENV, DEPLOY_INFRA_REVISION: pinnedRevision };

const guard =
	(name: string, env: NodeJS.ProcessEnv, product = SELF_HOSTED_WEB, engineHas = everything) =>
	() =>
		guardInfrastructure(
			stage(name, env, product),
			env,
			engineHas,
			infraSpec(stage(name, env, product), product)
		);

const prodSpec = () => {
	const docker = infraSpec(stage('prod'), SELF_HOSTED_WEB).docker;
	if (!docker?.proxy || !docker.proxyData) throw new Error('The test product has a Caddy proxy.');
	return { ...docker, proxy: docker.proxy, proxyData: docker.proxyData };
};

describe('infrastructure revision on a retained stage', () => {
	it('deploys with the pinned revision of an unchanged checkout', () => {
		expect(guard('prod', pinned)).not.toThrow();
	});

	it('refuses a Docker stage without a pinned revision', () => {
		expect(guard('prod', ENV)).toThrow(/DEPLOY_INFRA_REVISION is unset/);
	});

	it('deploys a Cloudflare and Convex Cloud stage without a pinned revision', () => {
		expect(guard('prod', ENV, PRODUCT)).not.toThrow();
	});

	it('refuses a changed endpoint behind the same context name', () => {
		const moved = { ...pinned, DEPLOY_DOCKER_ENDPOINT: 'host=ssh://deploy@two.example.test' };
		expect(guard('prod', moved)).toThrow(/operator step/);
	});

	it('refuses a switch of the web target that empties the spec', () => {
		expect(guard('prod', pinned, PRODUCT)).toThrow(/operator step/);
	});

	it.each([
		['a changed Caddyfile', { caddyfile: 'changed' }],
		['a changed proxy Dockerfile', { dockerfile: 'changed' }]
	])('refuses %s', (_case, image) => {
		const spec = prodSpec();
		const changed = {
			docker: { ...spec, proxy: { ...spec.proxy, image: { ...spec.proxy.image, ...image } } }
		};
		expect(() => guardInfrastructure(stage('prod'), pinned, everything, changed)).toThrow(
			/operator step/
		);
	});

	it('refuses a changed resource id', () => {
		const spec = prodSpec();
		const changed = { docker: { ...spec, net: { ...spec.net, fqn: 'SaasStarter/prod/Network' } } };
		expect(() => guardInfrastructure(stage('prod'), pinned, everything, changed)).toThrow(
			/operator step/
		);
	});

	it('hashes the files the proxy image builds from', () => {
		const sha = (name: string) =>
			createHash('sha256')
				.update(readFileSync(path.join(REPO_ROOT, 'docker', name), 'utf8'))
				.digest('hex');
		expect(prodSpec().proxy.image).toEqual({
			dockerfile: sha('caddy.Dockerfile'),
			caddyfile: sha('Caddyfile')
		});
	});
});

describe('infrastructure presence on a retained stage', () => {
	const missingVolume: EngineHas = (_endpoint, kind) => kind !== 'volume';

	it('refuses to create a missing volume', () => {
		expect(guard('prod', pinned, SELF_HOSTED_WEB, missingVolume)).toThrow(
			/missing volume saas-starter-prod-proxy-data/
		);
	});

	it('creates a missing volume when the operator allows it', () => {
		const allowed = { ...pinned, DEPLOY_INFRA_CREATE: '1' };
		expect(guard('prod', allowed, SELF_HOSTED_WEB, missingVolume)).not.toThrow();
	});

	it('refuses a leftover permission to create', () => {
		expect(guard('prod', { ...pinned, DEPLOY_INFRA_CREATE: '1' })).toThrow(
			/Delete DEPLOY_INFRA_CREATE/
		);
	});
});

describe('infrastructure on a rehearsal stage', () => {
	it('deploys without a pinned revision and with missing resources', () => {
		expect(guard('selfhost-web', ENV, SELF_HOSTED_WEB, () => false)).not.toThrow();
	});
});

describe('proxy origin', () => {
	it.each([
		[
			'a retained stage on a loopback origin',
			'prod',
			{ ...ENV, SITE_URL: 'http://127.0.0.1:8088' }
		],
		[
			'a rehearsal on a public origin',
			'selfhost-web',
			{ ...ENV, DEPLOY_ORIGIN: 'http://app.example.test' }
		]
	])('refuses plain HTTP for %s', (_case, name, env) => {
		expect(() => infraSpec(stage(name, env), SELF_HOSTED_WEB)).toThrow(/plain HTTP/);
	});

	it('serves plain HTTP for a rehearsal on a loopback origin', () => {
		expect(infraSpec(stage('selfhost-web'), SELF_HOSTED_WEB).docker?.proxy?.ports).toEqual([
			{ external: 8088, internal: 80 }
		]);
	});
});

describe('infrastructure props', () => {
	it('applies exactly the spec', () => {
		const spec = prodSpec();
		expect(netProps(spec.net, spec.engine.name)).toEqual({
			name: spec.net.name,
			driver: spec.net.driver,
			attachable: spec.net.attachable,
			context: spec.engine.name
		});
		expect(volumeProps(spec.proxyData, spec.engine.name)).toEqual({
			name: spec.proxyData.name,
			context: spec.engine.name
		});
		const proxy = spec.proxy;
		expect(
			proxyProps(proxy, {
				engine: spec.engine.name,
				image: 'proxy-image',
				data: spec.proxyData.name,
				net: spec.net.name
			})
		).toEqual({
			name: proxy.name,
			image: 'proxy-image',
			context: spec.engine.name,
			environment: { ...proxy.environment },
			ports: proxy.ports.map((port) => ({ ...port })),
			volumes: proxy.volumes.map((volume) => ({ ...volume })),
			networks: proxy.networks.map((network) => ({ ...network })),
			restart: proxy.restart,
			start: proxy.start
		});
	});
});

describe('web image tag', () => {
	const release = (sha: string) => ({
		build: 'production' as const,
		origin: 'https://app.example.test',
		sha,
		convex: { url: 'https://one.convex.cloud', siteUrl: 'https://one.convex.site' }
	});

	it('keeps the tag of the previous release when the next one builds', () => {
		const previous = webImageTag({ build: 'production' }, release('a'.repeat(40)));
		expect(webImageTag({ build: 'production' }, release('b'.repeat(40)))).not.toBe(previous);
		expect(webImageTag({ build: 'production' }, release('a'.repeat(40)))).toBe(previous);
	});
});
