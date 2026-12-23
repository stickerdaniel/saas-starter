import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'bun:test';
import * as Redacted from 'effect/Redacted';
import { REPO_ROOT } from './app.ts';
import { guardInfrastructure, infraRevision, infraSpec, type EngineHas } from './infra-revision.ts';
import { PRODUCT, type Product } from './product.ts';
import { resolveStage } from './stage.ts';
import {
	backendProps,
	netProps,
	proxyImageTag,
	proxyProps,
	volumeProps,
	webImageTag,
	webRuntimeEnv
} from './targets/docker.ts';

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
	if (!docker?.net || !docker.proxy || !docker.proxyData)
		throw new Error('The test product has a network and a Caddy proxy.');
	return { ...docker, net: docker.net, proxy: docker.proxy, proxyData: docker.proxyData };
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
			caddyfile: sha('Caddyfile'),
			options: ['--provenance=false'],
			tag: 'dockerfile+caddyfile+options'
		});
	});

	it('refuses the revision pinned before the proxy image tag covered its Dockerfile', () => {
		const caddyfileTag = structuredClone(prodSpec());
		Reflect.deleteProperty(caddyfileTag.proxy.image, 'tag');
		const previous = { ...ENV, DEPLOY_INFRA_REVISION: infraRevision({ docker: caddyfileTag }) };
		expect(guard('prod', previous)).toThrow(/operator step/);
	});

	it('tags the proxy image anew when only its Dockerfile changes', () => {
		const { proxy } = prodSpec();
		const changed = { image: { ...proxy.image, dockerfile: 'changed' } };
		expect(proxyImageTag(changed)).not.toBe(proxyImageTag(proxy));
		expect(proxyImageTag(proxy)).toMatch(/^[0-9a-f]{12}$/);
	});

	it('tags the proxy image anew when only its build options change', () => {
		const { proxy } = prodSpec();
		const changed = { image: { ...proxy.image, options: [...proxy.image.options, '--pull'] } };
		expect(proxyImageTag(changed)).not.toBe(proxyImageTag(proxy));
	});
});

describe('infrastructure presence on a retained stage', () => {
	const missingVolume: EngineHas = (_endpoint, kind) => kind !== 'volume';

	it('refuses to create a missing volume', () => {
		expect(guard('prod', pinned, SELF_HOSTED_WEB, missingVolume)).toThrow(
			`missing volume ${PRODUCT.name}-prod-proxy-data`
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
		['a retained stage on localhost', 'prod', { ...ENV, SITE_URL: 'http://localhost:8088' }],
		[
			'a rehearsal on a public origin',
			'selfhost-web',
			{ ...ENV, DEPLOY_ORIGIN: 'http://app.example.test' }
		],
		[
			'a rehearsal on a hostname that starts like a private address',
			'selfhost-web',
			{ ...ENV, DEPLOY_ORIGIN: 'http://10.example.test:8088' }
		]
	])('refuses plain HTTP for %s', (_case, name, env) => {
		expect(() => infraSpec(stage(name, env), SELF_HOSTED_WEB)).toThrow(/plain HTTP/);
	});

	it.each(['http://127.0.0.1:8088', 'http://localhost:8088'])(
		'serves plain HTTP for a rehearsal on the loopback origin %s',
		(origin) => {
			const rehearsal = stage('selfhost-web', { ...ENV, DEPLOY_ORIGIN: origin });
			expect(infraSpec(rehearsal, SELF_HOSTED_WEB).docker?.proxy?.ports).toEqual([
				{ external: 8088, internal: 80 }
			]);
		}
	);

	it('listens in the proxy on every port it publishes for a managed rehearsal', () => {
		const rehearsal = stage('selfhost', {
			...ENV,
			CONVEX_SELF_HOSTED_URL: 'http://172.17.0.1:3210',
			CONVEX_SELF_HOSTED_SITE_URL: 'http://172.17.0.1:3211',
			CONVEX_INSTANCE_SECRET: 'd'.repeat(64)
		});
		const proxy = infraSpec(rehearsal).docker?.proxy;
		if (!proxy) throw new Error('A managed rehearsal runs the stack proxy.');
		const listening = Object.entries(proxy.environment)
			.filter(([name]) => name.endsWith('ADDRESS'))
			.map(([, address]) => Number(address.slice(1)));
		expect(listening.sort()).toEqual(proxy.ports.map((mapping) => mapping.internal).sort());
	});

	it('serves plain HTTP for a rehearsal on the bridge gateway address', () => {
		const gateway = stage('selfhost-web', { ...ENV, DEPLOY_ORIGIN: 'http://172.17.0.1:8088' });
		expect(infraSpec(gateway, SELF_HOSTED_WEB).docker?.proxy?.ports).toEqual([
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

const MANAGED: Product = {
	...PRODUCT,
	hosting: { ...PRODUCT.hosting, production: { web: 'docker', backend: 'selfHosted' } },
	backend: { ...PRODUCT.backend, form: 'managed' }
};

const MANAGED_ENV = {
	...ENV,
	CONVEX_SELF_HOSTED_URL: 'https://api.example.test',
	CONVEX_SELF_HOSTED_SITE_URL: 'https://actions.example.test',
	CONVEX_SELF_HOSTED_ADMIN_KEY: 'admin-key',
	CONVEX_INSTANCE_SECRET: 'd'.repeat(64)
};

const managedSpec = (product = MANAGED, env: NodeJS.ProcessEnv = MANAGED_ENV) =>
	infraSpec(stage('prod', env, product), product);

const managedPinned = { ...MANAGED_ENV, DEPLOY_INFRA_REVISION: infraRevision(managedSpec()) };

const managedGuard =
	(product: Product, env: NodeJS.ProcessEnv = managedPinned, engineHas = everything) =>
	() =>
		guardInfrastructure(stage('prod', env, product), env, engineHas, managedSpec(product, env));

describe('infrastructure revision of a managed backend', () => {
	it('deploys an unchanged backend with the pinned revision', () => {
		expect(managedGuard(MANAGED)).not.toThrow();
	});

	it('refuses a changed backend environment', () => {
		const tuned: Product = {
			...MANAGED,
			backend: {
				...MANAGED.backend,
				environment: { ...MANAGED.backend.environment, MAX_ISOLATE_WORKERS: '20' }
			}
		};
		expect(managedGuard(tuned)).toThrow(/operator step/);
	});

	it('refuses a changed stop grace period of the stack defaults', () => {
		const docker = managedSpec().docker;
		if (!docker?.backend) throw new Error('The test product runs a managed backend.');
		const changed = {
			docker: { ...docker, backend: { ...docker.backend, stopTimeout: '10 seconds' as const } }
		};
		expect(() =>
			guardInfrastructure(stage('prod', managedPinned, MANAGED), managedPinned, everything, changed)
		).toThrow(/operator step/);
	});

	it('refuses a changed volume name', () => {
		const docker = managedSpec().docker;
		if (!docker?.backendData) throw new Error('The test product runs a managed backend.');
		const changed = {
			docker: { ...docker, backendData: { ...docker.backendData, name: 'other-data' } }
		};
		expect(() =>
			guardInfrastructure(stage('prod', managedPinned, MANAGED), managedPinned, everything, changed)
		).toThrow(/operator step/);
	});

	it('refuses a changed instance secret', () => {
		expect(
			managedGuard(MANAGED, { ...managedPinned, CONVEX_INSTANCE_SECRET: 'e'.repeat(64) })
		).toThrow(/operator step/);
	});

	it('refuses a switch of the backend form', () => {
		const external: Product = { ...MANAGED, backend: { ...MANAGED.backend, form: 'external' } };
		expect(managedGuard(external)).toThrow(/operator step/);
	});

	it('refuses to create a missing backend volume', () => {
		const missingData: EngineHas = (_endpoint, kind, name) =>
			!(kind === 'volume' && name === `${PRODUCT.name}-prod-backend-data`);
		expect(managedGuard(MANAGED, managedPinned, missingData)).toThrow(
			`missing volume ${PRODUCT.name}-prod-backend-data`
		);
	});

	it('keeps the backend container out of the retained resources', () => {
		const docker = managedSpec().docker;
		expect([docker?.backendData?.removal, docker?.backend?.removal]).toEqual(['retain', 'destroy']);
	});

	it('applies exactly the spec with the secrets the spec hashes', () => {
		const docker = managedSpec().docker;
		if (!docker?.net || !docker.backend || !docker.backendData)
			throw new Error('The test product runs a managed backend.');
		const secret = Redacted.make('d'.repeat(64));
		const props = backendProps(
			docker.backend,
			{ engine: docker.engine.name, data: docker.backendData.name, net: docker.net.name },
			{ instanceSecret: secret, postgresUrl: undefined }
		);
		expect(props).toEqual({
			name: docker.backend.name,
			image: docker.backend.image,
			context: docker.engine.name,
			environment: { ...docker.backend.environment, INSTANCE_SECRET: secret },
			memory: docker.backend.memory,
			memorySwap: docker.backend.memorySwap,
			annotations: { ...docker.backend.annotations },
			stopSignal: docker.backend.stopSignal,
			stopTimeout: docker.backend.stopTimeout,
			healthcheck: { ...docker.backend.healthcheck, cmd: [...docker.backend.healthcheck.cmd] },
			restart: docker.backend.restart,
			volumes: docker.backend.volumes.map((volume) => ({ ...volume })),
			networks: docker.backend.networks.map((network) => ({ ...network })),
			logDriver: docker.backend.log.driver,
			logOptions: { ...docker.backend.log.options },
			start: docker.backend.start
		});
		expect(docker.backend.instanceSecret).toBe(
			createHash('sha256').update('d'.repeat(64)).digest('hex')
		);
	});

	it('gives a rehearsal backend 5 seconds per function and keeps production at the upstream limit', () => {
		const rehearsal = {
			...MANAGED_ENV,
			DEPLOY_ORIGIN: 'http://127.0.0.1:8088',
			CONVEX_SELF_HOSTED_URL: 'http://127.0.0.1:3210',
			CONVEX_SELF_HOSTED_SITE_URL: 'http://127.0.0.1:3211'
		};
		const preview = infraSpec(stage('selfhost', rehearsal, MANAGED), MANAGED).docker?.backend;
		const production = managedSpec().docker?.backend;
		expect(preview?.environment.DATABASE_UDF_USER_TIMEOUT_SECONDS).toBe('5');
		expect(production?.environment).not.toHaveProperty('DATABASE_UDF_USER_TIMEOUT_SECONDS');
	});

	it('refuses a preview environment entry the stack sets itself', () => {
		const instance: Product = {
			...MANAGED,
			backend: { ...MANAGED.backend, previewEnvironment: { INSTANCE_NAME: 'other' } }
		};
		expect(() => managedSpec(instance)).toThrow(/sets INSTANCE_NAME, which the stack sets itself/);
	});

	it('refuses an environment entry the stack sets itself', () => {
		const postgres: Product = {
			...MANAGED,
			backend: { ...MANAGED.backend, environment: { POSTGRES_URL: 'postgres://db.example.test' } }
		};
		expect(() => managedSpec(postgres)).toThrow(/sets POSTGRES_URL, which the stack sets itself/);
	});

	it('routes the 2 backend addresses through the proxy', () => {
		const rehearsal = {
			...MANAGED_ENV,
			DEPLOY_ORIGIN: 'http://127.0.0.1:8088',
			CONVEX_SELF_HOSTED_URL: 'http://127.0.0.1:3210',
			CONVEX_SELF_HOSTED_SITE_URL: 'http://127.0.0.1:3211'
		};
		const proxy = infraSpec(stage('selfhost', rehearsal, MANAGED), MANAGED).docker?.proxy;
		expect(proxy?.environment).toMatchObject({
			CONVEX_ADDRESS: ':3210',
			CONVEX_SITE_ADDRESS: ':3211',
			CONVEX_UPSTREAM: `${PRODUCT.name}-selfhost-backend`
		});
		expect(proxy?.ports).toEqual([
			{ external: 8088, internal: 80 },
			{ external: 3210, internal: 3210 },
			{ external: 3211, internal: 3211 }
		]);
	});
});

const EXTERNAL: Product = { ...MANAGED, backend: { ...MANAGED.backend, form: 'external' } };

describe('infrastructure revision of an external backend', () => {
	const env = { ...MANAGED_ENV, CONVEX_INTERNAL_URL: 'http://10.0.0.5:3210' };
	const pinnedEnv = {
		...env,
		DEPLOY_INFRA_REVISION: infraRevision(infraSpec(stage('prod', env, EXTERNAL), EXTERNAL))
	};

	it('deploys to the pinned backend, also with a rotated admin key', () => {
		expect(guard('prod', pinnedEnv, EXTERNAL)).not.toThrow();
		const rotated = { ...pinnedEnv, CONVEX_SELF_HOSTED_ADMIN_KEY: 'rotated-key' };
		expect(guard('prod', rotated, EXTERNAL)).not.toThrow();
	});

	it.each([
		['API address', { CONVEX_SELF_HOSTED_URL: 'https://api.other.test' }],
		['HTTP actions address', { CONVEX_SELF_HOSTED_SITE_URL: 'https://actions.other.test' }],
		['internal address', { CONVEX_INTERNAL_URL: 'http://10.0.0.6:3210' }]
	])('refuses a changed %s', (_case, change) => {
		expect(guard('prod', { ...pinnedEnv, ...change }, EXTERNAL)).toThrow(/operator step/);
	});
});

describe('web reads of the backend', () => {
	it('reads a managed backend over the stage network', () => {
		expect(webRuntimeEnv(stage('prod', MANAGED_ENV, MANAGED), MANAGED)).toEqual({
			CONVEX_INTERNAL_URL: `http://${PRODUCT.name}-prod-backend:3210`
		});
	});

	it('reads an external backend through the internal address the operator sets', () => {
		const internal = { ...MANAGED_ENV, CONVEX_INTERNAL_URL: 'http://10.0.0.5:3210' };
		expect(webRuntimeEnv(stage('prod', internal, EXTERNAL), EXTERNAL)).toEqual({
			CONVEX_INTERNAL_URL: 'http://10.0.0.5:3210'
		});
		expect(webRuntimeEnv(stage('prod', MANAGED_ENV, EXTERNAL), EXTERNAL)).toEqual({});
	});

	it('refuses plain HTTP to an external backend on a public address', () => {
		const exposed = { ...MANAGED_ENV, CONVEX_INTERNAL_URL: 'http://convex.example.test:3210' };
		expect(() => webRuntimeEnv(stage('prod', exposed, EXTERNAL), EXTERNAL)).toThrow(/plain HTTP/);
	});
});

describe('infrastructure of a stage on a shared host', () => {
	const shared = () =>
		infraSpec(
			stage('selfhost-pr-7', {
				DEPLOY_DOCKER_ENDPOINT: ENV.DEPLOY_DOCKER_ENDPOINT,
				DEPLOY_PREVIEW_ORIGIN: 'https://example-previews.dev',
				CONVEX_INSTANCE_SECRET: 'd'.repeat(64)
			})
		).docker;

	it('holds a backend and its volume, and no network or proxy of its own', () => {
		const spec = shared();
		expect(spec?.backend).toMatchObject({
			name: `${PRODUCT.name}-selfhost-pr-7-backend`,
			networks: [{ name: `${PRODUCT.name}-previews` }],
			volumes: [{ hostPath: `${PRODUCT.name}-selfhost-pr-7-backend-data` }]
		});
		expect(spec?.backendData).toMatchObject({
			name: `${PRODUCT.name}-selfhost-pr-7-backend-data`,
			removal: 'destroy'
		});
		expect([spec?.net, spec?.proxy, spec?.proxyData]).toEqual([undefined, undefined, undefined]);
	});
});
