import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { appOrigin } from './app.ts';
import { PRODUCT, type Product } from './product.ts';
import { previewHost, resolveStage, type ExternalBackend, type Stage } from './stage.ts';
import { dockerInfra, type DockerInfra } from './targets/docker.ts';

export interface InfraSpec {
	readonly docker?: DockerInfra;
	readonly externalBackend?: Pick<ExternalBackend, 'url' | 'siteUrl' | 'internalUrl'>;
}

export type EngineObject = 'network' | 'volume' | 'container';

export type EngineHas = (endpoint: string, kind: EngineObject, name: string) => boolean;

function externalBackend({ backend }: Stage): InfraSpec['externalBackend'] {
	if (backend.kind !== 'selfHosted' || backend.form !== 'external') return undefined;
	const { url, siteUrl, internalUrl } = backend;
	return { url, siteUrl, internalUrl };
}

export const infraSpec = (stage: Stage, product: Product = PRODUCT): InfraSpec => ({
	docker: stage.web.kind === 'docker' ? dockerInfra(stage, stage.web, product) : undefined,
	externalBackend: externalBackend(stage)
});

const canonical = (value: unknown): unknown =>
	Array.isArray(value)
		? value.map(canonical)
		: value !== null && typeof value === 'object'
			? Object.fromEntries(
					Object.entries(value)
						.filter(([, item]) => item !== undefined)
						.sort(([a], [b]) => (a < b ? -1 : 1))
						.map(([key, item]) => [key, canonical(item)])
				)
			: value;

export const infraRevision = (spec: InfraSpec) =>
	createHash('sha256')
		.update(JSON.stringify(canonical(spec)))
		.digest('hex');

const engineObjects = (spec: DockerInfra): ReadonlyArray<readonly [EngineObject, string]> => [
	...(spec.net ? [['network', spec.net.name] as const] : []),
	...(spec.proxyData ? [['volume', spec.proxyData.name] as const] : []),
	...(spec.proxy ? [['container', spec.proxy.name] as const] : []),
	...(spec.backendData ? [['volume', spec.backendData.name] as const] : []),
	...(spec.backend ? [['container', spec.backend.name] as const] : [])
];

export function guardInfrastructure(
	stage: Stage,
	env: NodeJS.ProcessEnv,
	engineHas: EngineHas,
	spec: InfraSpec = infraSpec(stage)
): void {
	if (!stage.retain) return;
	const revision = infraRevision(spec);
	const pinned = env.DEPLOY_INFRA_REVISION || undefined;
	if (pinned !== undefined ? pinned !== revision : spec.docker !== undefined)
		throw new Error(
			`Stage ${stage.name} has infrastructure revision ${revision}, and DEPLOY_INFRA_REVISION is ${pinned ?? 'unset'}. ` +
				'An infrastructure change is an operator step: back up, set DEPLOY_INFRA_REVISION to the new revision, then deploy.'
		);
	const docker = spec.docker;
	if (!docker) return;
	const missing = engineObjects(docker)
		.filter(([kind, name]) => !engineHas(docker.endpoint, kind, name))
		.map(([kind, name]) => `${kind} ${name}`);
	const create = env.DEPLOY_INFRA_CREATE === '1';
	if (missing.length > 0 && !create)
		throw new Error(
			`Stage ${stage.name} is missing ${missing.join(', ')} on its engine. ` +
				'Set DEPLOY_INFRA_CREATE=1 for a first deploy or after a restore.'
		);
	if (missing.length === 0 && create)
		throw new Error(`Stage ${stage.name} has all its infrastructure. Delete DEPLOY_INFRA_CREATE.`);
}

export function requirePreviewHost(stage: Pick<Stage, 'name' | 'web'>, engineHas: EngineHas): void {
	const { web } = stage;
	if (web.kind !== 'docker' || web.proxy !== 'shared') return;
	const { network, proxy } = previewHost();
	const missing = (
		[
			['network', network],
			['container', proxy]
		] as const
	).filter(([kind, name]) => !engineHas(web.endpoint, kind, name));
	if (missing.length > 0)
		throw new Error(
			`Stage ${stage.name} needs the ${missing.map((object) => object.join(' ')).join(' and the ')} on its engine. ` +
				'Bootstrap the host first: docs/deployment/self-hosted.md, section "Preview host".'
		);
}

export const dockerHost = (endpoint: string) =>
	endpoint
		.split(',')
		.find((part) => part.startsWith('host='))
		?.slice('host='.length) ?? endpoint;

export const engineHas: EngineHas = (endpoint, kind, name) =>
	spawnSync('docker', ['-H', dockerHost(endpoint), kind, 'inspect', name], { stdio: 'ignore' })
		.status === 0;

if (import.meta.main) {
	const { values } = parseArgs({
		args: process.argv.slice(2),
		options: { stage: { type: 'string' } },
		strict: true
	});
	if (!values.stage) throw new Error('--stage is required.');
	console.log(infraRevision(infraSpec(resolveStage(values.stage, process.env, appOrigin))));
}
