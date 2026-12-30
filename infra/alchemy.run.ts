import * as Cloudflare from '@alchemy.run/cloudflare';
import * as Convex from '@alchemy.run/convex';
import * as SelfHosted from '@alchemy.run/convex/SelfHosted';
import * as Docker from '@alchemy.run/docker';
import * as Alchemy from 'alchemy';
import * as Command from 'alchemy/Command';
import * as Output from 'alchemy/Output';
import * as RemovalPolicy from 'alchemy/RemovalPolicy';
import { localState } from 'alchemy/State';
import { passphraseEncryption } from 'alchemy/State/PassphraseEncryption';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { appOrigin, appRuntime, BACKEND_ROOT, gateCommands, REPO_ROOT } from './app.ts';
import { stackInputs, type StackInputs } from './inputs.ts';
import { STACK_NAME } from './product.ts';
import { resolveStage, type Stage } from './stage.ts';
import type { BackendHandle } from './targets/backend.ts';
import { cloudflareWeb, type WebSpine } from './targets/cloudflare.ts';
import { convexCloudBackend } from './targets/convex-cloud.ts';
import { externalConvex, managedConvex } from './targets/convex-self-hosted.ts';
import { dockerInfrastructure, dockerWeb, webRuntimeEnv } from './targets/docker.ts';

interface WebHandle<Built extends { readonly artifact: Output.Output<string> }, Published, RB, RP> {
	readonly build: (
		appInput: WebSpine['appInput'],
		after: Output.Output<unknown>
	) => Effect.Effect<Built, never, RB>;
	readonly publish: (
		built: Built,
		after: Output.Output<unknown>,
		spine: WebSpine
	) => Effect.Effect<Published, never, RP>;
}

export const spine = <
	Built extends { readonly artifact: Output.Output<string> },
	Published,
	RF,
	RB,
	RP
>(
	stage: Stage,
	inputs: StackInputs,
	backend: BackendHandle<RF>,
	web: WebHandle<Built, Published, RB, RP>
) =>
	Effect.gen(function* () {
		const keep = <A, R>(resource: Effect.Effect<A, never, R>) =>
			stage.retain ? resource.pipe(RemovalPolicy.retain()) : resource;
		const base = {
			...(stage.web.kind === 'docker' && { runtime: 'node' as const }),
			build: stage.build,
			origin: stage.origin,
			sha: inputs.sha
		};
		const gates = gateCommands(stage);

		const prepare = yield* Command.Exec('Prepare', {
			command: gates.prepare,
			cwd: REPO_ROOT,
			memo: false,
			env: backend.gateEnv
		});

		const runtime = appRuntime(base, webRuntimeEnv(stage));
		const appInput = Output.all(backend.url, backend.siteUrl).pipe(
			Output.map(([url, siteUrl]) => ({ ...base, convex: { url, siteUrl } }))
		);

		const built = yield* web.build(appInput, prepare.hash.input);

		const functions = yield* keep(
			backend.functions(built.artifact.pipe(Output.map(() => BACKEND_ROOT)))
		);

		const afterPush = yield* Command.Exec('AfterPush', {
			command: gates.afterPush,
			cwd: REPO_ROOT,
			memo: false,
			env: {
				...backend.gateEnv,
				RELEASE_FUNCTIONS_HASH: functions.hash,
				RELEASE_COMMIT: inputs.sha
			}
		});

		const published = yield* web.publish(built, afterPush.hash.input, {
			appInput,
			runtime,
			backend
		});

		return {
			siteUrl: stage.origin,
			...published,
			convexUrl: backend.url,
			convexSiteUrl: backend.siteUrl,
			sha: inputs.sha
		};
	});

export const stageResources = (stage: Stage, inputs: StackInputs) =>
	Effect.gen(function* () {
		const { web, backend } = stage;
		if (web.kind === 'cloudflare') {
			if (backend.kind === 'cloud')
				return yield* spine(
					stage,
					inputs,
					yield* convexCloudBackend(stage, backend, inputs.runKey),
					cloudflareWeb(stage, web)
				);
			if (backend.form === 'external')
				return yield* spine(
					stage,
					inputs,
					externalConvex(stage, backend),
					cloudflareWeb(stage, web)
				);
			throw new Error(`Stage ${stage.name} runs a managed backend without a Docker engine.`);
		}
		const infra = yield* dockerInfrastructure(stage, web);
		const publish = dockerWeb(stage, web, infra.refs);
		if (backend.kind === 'cloud')
			return yield* spine(
				stage,
				inputs,
				yield* convexCloudBackend(stage, backend, inputs.runKey),
				publish
			);
		if (backend.form === 'external')
			return yield* spine(stage, inputs, externalConvex(stage, backend), publish);
		return yield* spine(stage, inputs, yield* managedConvex(stage, backend, infra), publish);
	});

const state = () =>
	process.env.DEPLOY_STATE === 'local'
		? localState().pipe(Layer.provide(passphraseEncryption()), Layer.orDie)
		: Cloudflare.state();

export default Alchemy.Stack(
	STACK_NAME,
	{
		providers: Layer.mergeAll(
			Cloudflare.providers(),
			Convex.providers(),
			SelfHosted.providers(),
			Docker.providers()
		),
		state: state()
	},
	Effect.gen(function* () {
		const inputs = stackInputs(process.env);
		const stage = resolveStage(yield* Alchemy.Stage, process.env, appOrigin);
		return yield* stageResources(stage, inputs);
	})
);
