import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as Docker from '@alchemy.run/docker';
import * as Output from 'alchemy/Output';
import * as RemovalPolicy from 'alchemy/RemovalPolicy';
import * as Effect from 'effect/Effect';
import * as Redacted from 'effect/Redacted';
import infraPackage from '../package.json' with { type: 'json' };
import { appBuildMap, REPO_ROOT, type AppStageInput } from '../app.ts';
import { PRODUCT, STACK_NAME, type Product } from '../product.ts';
import type { DockerWeb, Stage } from '../stage.ts';
import type { WebSpine } from './cloudflare.ts';

const DOCKER_ROOT = path.join(REPO_ROOT, 'docker');
const WEB_PORT = 3000;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const fileSha = (name: string) => sha256(readFileSync(path.join(DOCKER_ROOT, name), 'utf8'));

type Removal = 'retain' | 'destroy';

interface Named {
	readonly fqn: string;
	readonly name: string;
	readonly removal: Removal;
}

export interface NetSpec extends Named {
	readonly driver: 'overlay';
	readonly attachable: true;
}

export interface ProxySpec extends Named {
	readonly image: { readonly dockerfile: string; readonly caddyfile: string };
	readonly environment: { readonly SITE_ADDRESS: string; readonly WEB_UPSTREAM: string };
	readonly ports: ReadonlyArray<{ readonly external: number; readonly internal: number }>;
	readonly volumes: ReadonlyArray<{ readonly hostPath: string; readonly containerPath: string }>;
	readonly networks: ReadonlyArray<{ readonly name: string }>;
	readonly restart: 'unless-stopped';
	readonly start: true;
}

export interface DockerInfra {
	readonly endpoint: string;
	readonly provider: string;
	readonly engine: Named;
	readonly net: NetSpec;
	readonly proxyData?: Named;
	readonly proxy?: ProxySpec;
}

const proxyPorts = (origin: URL): ProxySpec['ports'] =>
	origin.protocol === 'http:'
		? [{ external: Number(origin.port || 80), internal: 80 }]
		: [
				{ external: 80, internal: 80 },
				{ external: 443, internal: 443 }
			];

export const serviceName = (stage: Pick<Stage, 'name'>, product: Product = PRODUCT) =>
	`${product.name}-${stage.name}-web`;

export function dockerInfra(
	stage: Pick<Stage, 'name' | 'origin' | 'retain'>,
	web: Pick<DockerWeb, 'endpoint'>,
	product: Product = PRODUCT
): DockerInfra {
	const prefix = `${product.name}-${stage.name}`;
	const removal: Removal = stage.retain ? 'retain' : 'destroy';
	const named = (id: string, name: string): Named => ({
		fqn: `${STACK_NAME}/${stage.name}/${id}`,
		name,
		removal
	});
	const net: NetSpec = { ...named('Net', prefix), driver: 'overlay', attachable: true };
	const base = {
		endpoint: web.endpoint,
		provider: infraPackage.dependencies['@alchemy.run/docker'],
		engine: named('Engine', prefix),
		net
	};
	if (product.web.proxy === 'external') return base;
	const origin = new URL(stage.origin);
	if (origin.protocol === 'http:' && (stage.retain || !LOOPBACK.has(origin.hostname)))
		throw new Error(
			`Stage ${stage.name} serves ${stage.origin}: only a rehearsal on a loopback origin serves plain HTTP.`
		);
	const proxyData = named('ProxyData', `${prefix}-proxy-data`);
	return {
		...base,
		proxyData,
		proxy: {
			...named('Proxy', `${prefix}-proxy`),
			image: { dockerfile: fileSha('caddy.Dockerfile'), caddyfile: fileSha('Caddyfile') },
			environment: {
				SITE_ADDRESS: origin.protocol === 'http:' ? ':80' : origin.host,
				WEB_UPSTREAM: `tasks.${serviceName(stage, product)}`
			},
			ports: proxyPorts(origin),
			volumes: [{ hostPath: proxyData.name, containerPath: '/data' }],
			networks: [{ name: net.name }],
			restart: 'unless-stopped',
			start: true
		}
	};
}

export const engineProps = (spec: DockerInfra) => ({
	name: spec.engine.name,
	docker: spec.endpoint
});

export const netProps = <Ref>(spec: NetSpec, engine: Ref) => ({
	name: spec.name,
	driver: spec.driver,
	attachable: spec.attachable,
	context: engine
});

export const volumeProps = <Ref>(spec: Named, engine: Ref) => ({
	name: spec.name,
	context: engine
});

export const proxyProps = <Ref>(
	spec: ProxySpec,
	refs: { readonly engine: Ref; readonly image: Ref; readonly data: Ref; readonly net: Ref }
) => ({
	name: spec.name,
	image: refs.image,
	context: refs.engine,
	environment: { ...spec.environment },
	ports: spec.ports.map((port) => ({ ...port })),
	volumes: [{ hostPath: refs.data, containerPath: '/data' }],
	networks: [{ name: refs.net }],
	restart: spec.restart,
	start: spec.start
});

const kept = (removal: Removal) => RemovalPolicy.retain(removal === 'retain');

const mapLines = (map: Record<string, string>) =>
	Object.entries(map)
		.map(([name, value]) => `${name}=${value}`)
		.sort()
		.join('\n') + '\n';

const imageBuildEnv = (input: AppStageInput) => {
	const lines = mapLines(appBuildMap({ ...input, runtime: 'node' }));
	return { hash: sha256(lines), lines };
};

export const webImageTag = (stage: Pick<Stage, 'build'>, input: AppStageInput) =>
	`${stage.build}-${imageBuildEnv(input).hash.slice(0, 12)}`;

const healthcheck = (product: Product) => ({
	cmd: [
		'CMD',
		'node',
		'-e',
		'fetch(process.argv[1]).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))',
		new URL(product.web.healthcheck, `http://127.0.0.1:${WEB_PORT}`).href
	],
	interval: '2s',
	timeout: '2s',
	retries: 5,
	startPeriod: '60s'
});

const redactAll = (values: Record<string, string>) =>
	Object.fromEntries(Object.entries(values).map(([name, value]) => [name, Redacted.make(value)]));

export const dockerTarget = (stage: Stage, web: DockerWeb, product: Product = PRODUCT) =>
	Effect.gen(function* () {
		const spec = dockerInfra(stage, web, product);
		const engine = yield* Docker.Context('Engine', engineProps(spec)).pipe(
			kept(spec.engine.removal)
		);
		const net = yield* Docker.Network('Net', netProps(spec.net, engine.name)).pipe(
			kept(spec.net.removal)
		);
		if (spec.proxy && spec.proxyData) {
			const data = yield* Docker.Volume('ProxyData', volumeProps(spec.proxyData, engine.name)).pipe(
				kept(spec.proxyData.removal)
			);
			const image = yield* Docker.Image('ProxyImage', {
				name: spec.proxy.name,
				tag: spec.proxy.image.caddyfile.slice(0, 12),
				skipPush: true,
				context: engine.name,
				build: { context: DOCKER_ROOT, dockerfile: 'caddy.Dockerfile' }
			});
			yield* Docker.Container(
				'Proxy',
				proxyProps(spec.proxy, {
					engine: engine.name,
					image: image.imageRef,
					data: data.name,
					net: net.name
				})
			).pipe(kept(spec.proxy.removal));
		}
		return dockerWeb(stage, web, product, { engine: engine.name, net: net.name });
	});

const prebuilt = (imageRef: string, after: Output.Output<unknown>) => ({
	artifact: after.pipe(Output.map(() => imageRef)),
	image: after.pipe(Output.map(() => ({ imageRef })))
});

const dockerWeb = (
	stage: Stage,
	web: DockerWeb,
	product: Product,
	refs: { readonly engine: Output.Output<string>; readonly net: Output.Output<string> }
) => ({
	build: (appInput: Output.Output<AppStageInput>, after: Output.Output<unknown>) =>
		web.image
			? Effect.succeed(prebuilt(web.image, after))
			: Docker.Image('WebImage', {
					name: serviceName(stage, product),
					tag: appInput.pipe(Output.map((input) => webImageTag(stage, input))),
					skipPush: true,
					context: refs.engine,
					build: {
						context: REPO_ROOT,
						dockerfile: 'docker/node.Dockerfile',
						args: Output.all(appInput, after).pipe(
							Output.map(([input]) => ({ BUILD_ENV_HASH: imageBuildEnv(input).hash }))
						),
						secrets: Output.all(appInput, after).pipe(
							Output.map(([input]) => ({ buildenv: Redacted.make(imageBuildEnv(input).lines) }))
						)
					}
				}).pipe(
					Effect.map((image) => ({
						artifact: image.imageRef,
						image: Output.all(image.imageRef, image.imageId).pipe(
							Output.map(([imageRef, imageId]) => ({ imageRef, imageId }))
						)
					}))
				),
	publish: (
		built: { readonly image: Output.Output<{ imageRef: string; imageId?: string }> },
		after: Output.Output<unknown>,
		spine: WebSpine
	) =>
		Docker.Service('Web', {
			name: serviceName(stage, product),
			context: refs.engine,
			image: Output.all(built.image, after).pipe(Output.map(([image]) => image)),
			networks: [refs.net],
			endpointMode: 'dnsrr',
			replicas: 1,
			environment: spine.appInput.pipe(
				Output.map((input) => ({
					...product.web.environment({
						stage: stage.name,
						origin: stage.origin,
						convex: input.convex ?? { url: '', siteUrl: '' }
					}),
					...spine.runtime.vars,
					...redactAll(spine.runtime.secrets),
					ORIGIN: stage.origin
				}))
			),
			healthcheck: healthcheck(product),
			updateConfig: { order: 'start-first', failureAction: 'rollback', monitor: '20s' },
			rollbackConfig: { order: 'start-first' },
			stopGracePeriod: '10s'
		}).pipe(
			Effect.map((service) => ({
				serviceName: service.name,
				image: service.image
			}))
		)
});
