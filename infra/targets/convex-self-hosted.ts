import * as Convex from '@alchemy.run/convex';
import * as SelfHosted from '@alchemy.run/convex/SelfHosted';
import * as Docker from '@alchemy.run/docker';
import * as Command from 'alchemy/Command';
import * as Output from 'alchemy/Output';
import * as RemovalPolicy from 'alchemy/RemovalPolicy';
import * as Effect from 'effect/Effect';
import * as Redacted from 'effect/Redacted';
import { REPO_ROOT } from '../app.ts';
import { selfHostedGateEnv } from '../credentials.ts';
import { PRODUCT, type Product } from '../product.ts';
import {
	functionsProps,
	sharedHostWeb,
	type ExternalBackend,
	type ManagedBackend,
	type Stage
} from '../stage.ts';
import { backendProps, kept, volumeProps, type DockerInfra, type EngineRefs } from './docker.ts';

export const convexEnv = (
	stage: Pick<Stage, 'build'>,
	env: NodeJS.ProcessEnv,
	product: Product = PRODUCT
): Record<string, Redacted.Redacted<string>> =>
	stage.build === 'preview'
		? Object.fromEntries(
				product.backend.convexEnv.flatMap((name) => {
					const value = env[name];
					return value ? [[name, Redacted.make(value)]] : [];
				})
			)
		: {};

const selfHostedFunctions =
	(stage: Stage, url: Output.Output<string>, adminKey: Output.Output<Redacted.Redacted<string>>) =>
	(rootDir: Output.Output<string>) => {
		const functions = Convex.Functions('Functions', {
			backend: { url, adminKey },
			...functionsProps(stage, rootDir, convexEnv(stage, process.env))
		});
		return sharedHostWeb(stage) ? functions.pipe(RemovalPolicy.retain()) : functions;
	};

export const externalConvex = (stage: Stage, backend: ExternalBackend) => {
	const url = Output.literal(backend.url);
	const adminKey = Output.literal(backend.adminKey);
	return {
		url,
		siteUrl: Output.literal(backend.siteUrl),
		gateEnv: selfHostedGateEnv(backend.url, backend.adminKey),
		functions: selfHostedFunctions(stage, url, adminKey)
	};
};

export const backendReadyEnv = (spec: DockerInfra, backend: Pick<ManagedBackend, 'url'>) => ({
	BACKEND_ENDPOINT: spec.endpoint,
	BACKEND_CONTAINER: spec.backend?.name ?? '',
	BACKEND_URL: backend.url
});

export const managedConvex = (
	stage: Stage,
	backend: ManagedBackend,
	infra: {
		readonly spec: DockerInfra;
		readonly refs: EngineRefs;
		readonly proxy: Output.Output<string> | undefined;
	}
) =>
	Effect.gen(function* () {
		const { spec, refs } = infra;
		if (!spec.backend || !spec.backendData)
			throw new Error(`Stage ${stage.name} has no managed backend in its infrastructure.`);
		const data = yield* Docker.Volume(
			'BackendData',
			volumeProps(spec.backendData, refs.engine)
		).pipe(kept(spec.backendData.removal));
		const container = yield* Docker.Container(
			'Backend',
			backendProps(spec.backend, { engine: refs.engine, data: data.name, net: refs.net }, backend)
		);
		const ready = yield* Command.Exec('BackendReady', {
			command: 'bun infra/backend-ready.ts',
			cwd: REPO_ROOT,
			memo: false,
			env: {
				...backendReadyEnv(spec, backend),
				BACKEND_ID: container.id,
				...(infra.proxy && { PROXY_ID: infra.proxy })
			}
		});
		const key = yield* SelfHosted.AdminKey('AdminKey', {
			instanceName: spec.backend.environment.INSTANCE_NAME ?? '',
			instanceSecret: backend.instanceSecret
		});
		const after = <A>(value: A) =>
			Output.all(ready.hash.input, key.value).pipe(Output.map(() => value));
		const url = after(backend.url);
		return {
			url,
			siteUrl: after(backend.siteUrl),
			gateEnv: selfHostedGateEnv(url, key.value),
			functions: selfHostedFunctions(stage, url, key.value)
		};
	});
