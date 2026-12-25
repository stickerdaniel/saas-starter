import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as Docker from '@alchemy.run/docker';
import * as Command from 'alchemy/Command';
import * as Output from 'alchemy/Output';
import * as RemovalPolicy from 'alchemy/RemovalPolicy';
import * as Effect from 'effect/Effect';
import * as Redacted from 'effect/Redacted';
import infraPackage from '../package.json' with { type: 'json' };
import { appBuildMap, REPO_ROOT, type AppStageInput } from '../app.ts';
import { blankCredentials } from '../credentials.ts';
import { isHostLocal } from '../inputs.ts';
import { PRODUCT, STACK_NAME, type Log, type Product } from '../product.ts';
import {
	managedBackend,
	previewHost,
	type DockerWeb,
	type ManagedBackend,
	type Stage
} from '../stage.ts';
import type { WebSpine } from './cloudflare.ts';

const DOCKER_ROOT = path.join(REPO_ROOT, 'docker');
const WEB_PORT = 3000;
const BACKEND_PORT = 3210;
const BACKEND_DATA = '/convex/data';
export const IMAGE_BUILD_OPTIONS = ['--provenance=false'];
export const STACK_ENVIRONMENT = [
	'INSTANCE_NAME',
	'INSTANCE_SECRET',
	'CONVEX_CLOUD_ORIGIN',
	'CONVEX_SITE_ORIGIN',
	'POSTGRES_URL',
	'DO_NOT_REQUIRE_SSL'
] as const;

export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const fileSha = (name: string) => sha256(readFileSync(path.join(DOCKER_ROOT, name), 'utf8'));

type Removal = 'retain' | 'destroy';

interface Named {
	readonly fqn: string;
	readonly name: string;
	readonly removal: Removal;
}

type Mount = { readonly hostPath: string; readonly containerPath: string };

export interface NetSpec extends Named {
	readonly driver: 'overlay';
	readonly attachable: true;
}

export interface ProxySpec extends Named {
	readonly image: {
		readonly dockerfile: string;
		readonly caddyfile: string;
		readonly options: readonly string[];
		readonly tag: 'dockerfile+caddyfile+options';
	};
	readonly environment: Readonly<Record<string, string>>;
	readonly ports: ReadonlyArray<{ readonly external: number; readonly internal: number }>;
	readonly volumes: readonly Mount[];
	readonly networks: ReadonlyArray<{ readonly name: string }>;
	readonly restart: 'unless-stopped';
	readonly start: true;
}

export interface BackendSpec extends Named {
	readonly image: string;
	readonly instanceSecret: string;
	readonly postgresUrl: string | undefined;
	readonly environment: Readonly<Record<string, string>>;
	readonly memory: string;
	readonly memorySwap: string;
	readonly annotations: Readonly<Record<string, string>>;
	readonly stopSignal: string;
	readonly stopTimeout: `${number} seconds`;
	readonly healthcheck: {
		readonly cmd: readonly string[];
		readonly interval: `${number} seconds`;
		readonly timeout: `${number} seconds`;
		readonly retries: number;
	};
	readonly restart: 'unless-stopped';
	readonly volumes: readonly Mount[];
	readonly networks: ReadonlyArray<{ readonly name: string; readonly aliases?: string[] }>;
	readonly log: Log;
	readonly start: true;
}

export interface DockerInfra {
	readonly endpoint: string;
	readonly provider: string;
	readonly engine: Named;
	readonly net?: NetSpec;
	readonly proxyData?: Named;
	readonly proxy?: ProxySpec;
	readonly backendData?: Named;
	readonly backend?: BackendSpec;
}

type InfraStage = Pick<Stage, 'name' | 'build' | 'origin' | 'retain' | 'backend' | 'slot'>;

const port = (url: URL) => Number(url.port || (url.protocol === 'http:' ? 80 : 443));

function served(stage: InfraStage, value: string, what: string): URL {
	const url = new URL(value);
	if (url.protocol === 'http:' && (stage.retain || !isHostLocal(url)))
		throw new Error(
			`Stage ${stage.name} serves ${what} at ${value}: only a rehearsal on a loopback or private address serves plain HTTP.`
		);
	return url;
}

const siteAddress = (url: URL) => (url.protocol === 'http:' ? `:${port(url)}` : url.host);

export const serviceName = (stage: Pick<Stage, 'name'>, product: Product = PRODUCT) =>
	`${product.name}-${stage.name}-web`;

export const backendName = (stage: Pick<Stage, 'name'>, product: Product = PRODUCT) =>
	`${product.name}-${stage.name}-backend`;

const slotAlias = ({ slot }: Pick<Stage, 'slot'>, nameOf: typeof serviceName, product: Product) =>
	slot === undefined ? {} : { aliases: [nameOf({ name: slot }, product)] };

export const webRuntimeEnv = (
	stage: Pick<Stage, 'name' | 'backend'>,
	product: Product = PRODUCT
): Record<string, string> => {
	const { backend } = stage;
	if (managedBackend(stage))
		return { CONVEX_INTERNAL_URL: `http://${backendName(stage, product)}:${BACKEND_PORT}` };
	if (backend.kind !== 'selfHosted' || backend.form !== 'external' || !backend.internalUrl)
		return {};
	const internal = new URL(backend.internalUrl);
	if (internal.protocol === 'http:' && !isHostLocal(internal))
		throw new Error(
			`CONVEX_INTERNAL_URL ${backend.internalUrl} is plain HTTP: use HTTPS, or a loopback or private address.`
		);
	return { CONVEX_INTERNAL_URL: backend.internalUrl };
};

function backendSpec(
	stage: InfraStage,
	backend: ManagedBackend,
	named: (id: string, name: string, removal?: Removal) => Named,
	refs: { readonly data: string; readonly net: string },
	product: Product
): BackendSpec {
	const { environment, previewEnvironment } = product.backend;
	const reserved = STACK_ENVIRONMENT.filter(
		(name) => name in environment || name in previewEnvironment
	);
	if (reserved.length > 0)
		throw new Error(`PRODUCT.backend sets ${reserved.join(', ')}, which the stack sets itself.`);
	const { postgres } = product.backend;
	return {
		...named('Backend', backendName(stage, product), 'destroy'),
		image: product.backend.image,
		instanceSecret: sha256(Redacted.value(backend.instanceSecret)),
		postgresUrl: backend.postgresUrl && sha256(Redacted.value(backend.postgresUrl)),
		environment: {
			...environment,
			...(stage.build === 'preview' && previewEnvironment),
			INSTANCE_NAME: `${product.name}-${stage.name}`,
			CONVEX_CLOUD_ORIGIN: backend.url,
			CONVEX_SITE_ORIGIN: backend.siteUrl,
			...(postgres && !postgres.requireSsl && { DO_NOT_REQUIRE_SSL: '1' })
		},
		memory: product.backend.memory,
		memorySwap: product.backend.memory,
		annotations: { 'org.systemd.property.MemorySwapMax': 'uint64 0' },
		stopSignal: 'SIGINT',
		stopTimeout: '30 seconds',
		healthcheck: {
			cmd: ['CMD', 'curl', '-f', `http://localhost:${BACKEND_PORT}/version`],
			interval: '5 seconds',
			timeout: '5 seconds',
			retries: 12
		},
		restart: 'unless-stopped',
		volumes: [{ hostPath: refs.data, containerPath: BACKEND_DATA }],
		networks: [{ name: refs.net, ...slotAlias(stage, backendName, product) }],
		log: product.backend.log,
		start: true
	};
}

function backendAddresses(stage: InfraStage, backend: ManagedBackend, upstream: string) {
	const url = served(stage, backend.url, 'its backend');
	const site = served(stage, backend.siteUrl, 'its backend HTTP actions');
	return {
		environment: {
			CONVEX_ADDRESS: siteAddress(url),
			CONVEX_SITE_ADDRESS: siteAddress(site),
			CONVEX_UPSTREAM: upstream
		},
		ports: [url, site]
			.filter((address) => address.protocol === 'http:')
			.map((address) => ({ external: port(address), internal: port(address) }))
	};
}

export function dockerInfra(
	stage: InfraStage,
	web: Pick<DockerWeb, 'endpoint' | 'proxy'>,
	product: Product = PRODUCT
): DockerInfra {
	const prefix = `${product.name}-${stage.name}`;
	const stageRemoval: Removal = stage.retain ? 'retain' : 'destroy';
	const named = (id: string, name: string, removal = stageRemoval): Named => ({
		fqn: `${STACK_NAME}/${stage.name}/${id}`,
		name,
		removal
	});
	const host = {
		endpoint: web.endpoint,
		provider: infraPackage.dependencies['@alchemy.run/docker'],
		engine: named('Engine', prefix)
	};
	const backend = managedBackend(stage);
	const managed = (net: string) => {
		if (!backend) return {};
		const backendData = named('BackendData', `${prefix}-backend-data`);
		return {
			backendData,
			backend: backendSpec(stage, backend, named, { data: backendData.name, net }, product)
		};
	};
	if (web.proxy === 'shared') return { ...host, ...managed(previewHost(product).network) };
	const net: NetSpec = { ...named('Net', prefix), driver: 'overlay', attachable: true };
	const base = { ...host, net };
	if (web.proxy === 'external') return base;
	const origin = served(stage, stage.origin, 'its origin');
	const convex = backend && backendAddresses(stage, backend, backendName(stage, product));
	const proxyData = named('ProxyData', `${prefix}-proxy-data`);
	const proxy: ProxySpec = {
		...named('Proxy', `${prefix}-proxy`),
		image: {
			dockerfile: fileSha('caddy.Dockerfile'),
			caddyfile: fileSha('Caddyfile'),
			options: IMAGE_BUILD_OPTIONS,
			tag: 'dockerfile+caddyfile+options'
		},
		environment: {
			SITE_ADDRESS: origin.protocol === 'http:' ? ':80' : origin.host,
			WEB_UPSTREAM: `tasks.${serviceName(stage, product)}`,
			...convex?.environment
		},
		ports:
			origin.protocol === 'http:'
				? [{ external: port(origin), internal: 80 }, ...(convex?.ports ?? [])]
				: [
						{ external: 80, internal: 80 },
						{ external: 443, internal: 443 }
					],
		volumes: [{ hostPath: proxyData.name, containerPath: '/data' }],
		networks: [{ name: net.name }],
		restart: 'unless-stopped',
		start: true
	};
	return { ...base, proxyData, proxy, ...managed(net.name) };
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

export const proxyImageTag = ({ image }: Pick<ProxySpec, 'image'>) =>
	sha256([image.dockerfile, image.caddyfile, ...image.options].join('\n')).slice(0, 12);

export const proxyProps = <Ref>(
	spec: ProxySpec,
	refs: { readonly engine: Ref; readonly image: Ref; readonly data: Ref; readonly net: Ref }
) => ({
	name: spec.name,
	image: refs.image,
	context: refs.engine,
	environment: { ...spec.environment },
	ports: spec.ports.map((mapping) => ({ ...mapping })),
	volumes: [{ hostPath: refs.data, containerPath: '/data' }],
	networks: [{ name: refs.net }],
	restart: spec.restart,
	start: spec.start
});

export const backendProps = <Ref>(
	spec: BackendSpec,
	refs: { readonly engine: Ref; readonly data: Ref; readonly net: Ref },
	secrets: Pick<ManagedBackend, 'instanceSecret' | 'postgresUrl'>
) => ({
	name: spec.name,
	image: spec.image,
	context: refs.engine,
	environment: {
		...spec.environment,
		INSTANCE_SECRET: secrets.instanceSecret,
		...(secrets.postgresUrl && { POSTGRES_URL: secrets.postgresUrl })
	},
	memory: spec.memory,
	memorySwap: spec.memorySwap,
	annotations: { ...spec.annotations },
	stopSignal: spec.stopSignal,
	stopTimeout: spec.stopTimeout,
	healthcheck: { ...spec.healthcheck, cmd: [...spec.healthcheck.cmd] },
	restart: spec.restart,
	volumes: [{ hostPath: refs.data, containerPath: BACKEND_DATA }],
	networks: spec.networks.map((network) => ({ ...network, name: refs.net })),
	logDriver: spec.log.driver,
	logOptions: { ...spec.log.options },
	start: spec.start
});

export const kept = (removal: Removal) => RemovalPolicy.retain(removal === 'retain');

const mapLines = (map: Record<string, string>) =>
	Object.entries(map)
		.map(([name, value]) => `${name}=${value}`)
		.sort()
		.join('\n') + '\n';

export const imageBuildEnv = (input: AppStageInput) => {
	const lines = mapLines(appBuildMap({ ...input, runtime: 'node' }));
	const hash = sha256(lines);
	return { hash, lines, args: { BUILD_ENV_HASH: hash, APP_BUILD_SHA: input.sha } };
};

const webImageTag = (stage: Pick<Stage, 'build'>, input: AppStageInput, deploy: string) =>
	`${stage.build}-${imageBuildEnv(input).hash.slice(0, 12)}-${deploy}`;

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

export interface EngineRefs {
	readonly engine: Output.Output<string>;
	readonly net: Output.Output<string>;
}

export const dockerInfrastructure = (stage: Stage, web: DockerWeb, product: Product = PRODUCT) =>
	Effect.gen(function* () {
		const spec = dockerInfra(stage, web, product);
		const engine = yield* Docker.Context('Engine', engineProps(spec)).pipe(
			kept(spec.engine.removal)
		);
		if (!spec.net) {
			const net = Output.literal(previewHost(product).network);
			return { spec, refs: { engine: engine.name, net } satisfies EngineRefs, proxy: undefined };
		}
		const net = yield* Docker.Network('Net', netProps(spec.net, engine.name)).pipe(
			kept(spec.net.removal)
		);
		const refs: EngineRefs = { engine: engine.name, net: net.name };
		if (!spec.proxy || !spec.proxyData) return { spec, refs, proxy: undefined };
		const data = yield* Docker.Volume('ProxyData', volumeProps(spec.proxyData, engine.name)).pipe(
			kept(spec.proxyData.removal)
		);
		const image = yield* Docker.Image('ProxyImage', {
			name: spec.proxy.name,
			tag: proxyImageTag(spec.proxy),
			skipPush: true,
			context: engine.name,
			build: {
				context: DOCKER_ROOT,
				dockerfile: 'caddy.Dockerfile',
				options: [...spec.proxy.image.options]
			}
		});
		const proxy = yield* Docker.Container(
			'Proxy',
			proxyProps(spec.proxy, {
				engine: engine.name,
				image: image.imageRef,
				data: data.name,
				net: net.name
			})
		).pipe(kept(spec.proxy.removal));
		return { spec, refs, proxy: proxy.id };
	});

export const webImageEnv = <Image, Sha>(image: Image, sha: Sha, endpoint: string) => ({
	...blankCredentials(),
	SENTRY_AUTH_TOKEN: '',
	WEB_IMAGE: image,
	WEB_SHA: sha,
	WEB_ENDPOINT: endpoint
});

const prebuilt = (
	web: DockerWeb,
	imageRef: string,
	appInput: Output.Output<AppStageInput>,
	after: Output.Output<unknown>
) =>
	Command.Exec('WebImage', {
		command: 'bun infra/web-image.ts',
		cwd: REPO_ROOT,
		memo: false,
		env: webImageEnv(
			after.pipe(Output.map(() => imageRef)),
			appInput.pipe(Output.map((input) => input.sha)),
			web.endpoint
		)
	}).pipe(
		Effect.map((check) => ({
			artifact: check.hash.input.pipe(Output.map(() => imageRef)),
			image: check.hash.input.pipe(Output.map(() => ({ imageRef })))
		}))
	);

export const dockerWeb = (
	stage: Stage,
	web: DockerWeb,
	refs: EngineRefs,
	product: Product = PRODUCT
) => ({
	build: (appInput: Output.Output<AppStageInput>, after: Output.Output<unknown>) =>
		Effect.gen(function* () {
			if (web.image) return yield* prebuilt(web, web.image, appInput, after);
			// A build that takes over the tag of the serving image removes that image from
			// the engine, and Swarm can then start no task of the serving release.
			const deploy = randomUUID().slice(0, 8);
			const image = yield* Docker.Image('WebImage', {
				name: serviceName(stage, product),
				tag: appInput.pipe(Output.map((input) => webImageTag(stage, input, deploy))),
				skipPush: true,
				context: refs.engine,
				build: {
					context: REPO_ROOT,
					dockerfile: 'docker/node.Dockerfile',
					options: [...IMAGE_BUILD_OPTIONS],
					args: Output.all(appInput, after).pipe(
						Output.map(([input]) => imageBuildEnv(input).args)
					),
					secrets: Output.all(appInput, after).pipe(
						Output.map(([input]) => ({ buildenv: Redacted.make(imageBuildEnv(input).lines) }))
					)
				}
			});
			return {
				artifact: image.imageRef,
				image: image.imageId.pipe(Output.map((imageRef) => ({ imageRef })))
			};
		}),
	publish: (
		built: { readonly image: Output.Output<{ imageRef: string }> },
		after: Output.Output<unknown>,
		spine: WebSpine
	) =>
		Docker.Service('Web', {
			name: serviceName(stage, product),
			context: refs.engine,
			image: Output.all(built.image, after).pipe(Output.map(([image]) => image)),
			networks: [{ name: refs.net, ...slotAlias(stage, serviceName, product) }],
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
			stopGracePeriod: '10s',
			memory: product.web.memory,
			memorySwap: product.web.swap,
			init: product.web.init,
			logDriver: product.web.log.driver,
			logOptions: { ...product.web.log.options }
		}).pipe(
			Effect.map((service) => ({
				serviceName: service.name,
				image: service.image
			}))
		)
});
