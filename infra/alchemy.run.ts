import * as Cloudflare from '@alchemy.run/cloudflare';
import * as Convex from '@alchemy.run/convex';
import * as Docker from '@alchemy.run/docker';
import * as Alchemy from 'alchemy';
import * as Command from 'alchemy/Command';
import * as Output from 'alchemy/Output';
import * as RemovalPolicy from 'alchemy/RemovalPolicy';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { appOrigin, appRuntime, BACKEND_ROOT, gateCommands, REPO_ROOT } from './app.ts';
import { stackInputs, type StackInputs } from './inputs.ts';
import { STACK_NAME } from './product.ts';
import { deployableTargets, functionsProps, resolveStage, type Stage } from './stage.ts';
import { cloudflareWeb, type WebSpine } from './targets/cloudflare.ts';
import { dockerTarget } from './targets/docker.ts';
import { convexCloudBackend, type BackendHandle } from './targets/convex-cloud.ts';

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

const spine = <Built extends { readonly artifact: Output.Output<string> }, Published, RB, RP>(
	stage: Stage,
	inputs: StackInputs,
	backend: BackendHandle,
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

		const runtime = appRuntime(base);
		const appInput = Output.all(backend.url, backend.siteUrl).pipe(
			Output.map(([url, siteUrl]) => ({ ...base, convex: { url, siteUrl } }))
		);

		const built = yield* web.build(appInput, prepare.hash.input);

		const functions = yield* keep(
			Convex.Functions(
				'Functions',
				functionsProps(
					stage,
					backend.functionsTarget,
					built.artifact.pipe(Output.map(() => BACKEND_ROOT))
				)
			)
		);

		const afterPush = yield* Command.Exec('AfterPush', {
			command: gates.afterPush,
			cwd: REPO_ROOT,
			memo: false,
			env: { ...backend.gateEnv, RELEASE_FUNCTIONS_HASH: functions.hash }
		});

		const published = yield* keep(
			web.publish(built, afterPush.hash.input, { appInput, runtime, backend })
		);

		return {
			siteUrl: stage.origin,
			...published,
			convexUrl: backend.url,
			convexSiteUrl: backend.siteUrl,
			sha: inputs.sha
		};
	});

export default Alchemy.Stack(
	STACK_NAME,
	{
		providers: Layer.mergeAll(Cloudflare.providers(), Convex.providers(), Docker.providers()),
		state: Cloudflare.state()
	},
	Effect.gen(function* () {
		const inputs = stackInputs(process.env);
		const stage = resolveStage(yield* Alchemy.Stage, process.env, appOrigin);
		const targets = deployableTargets(stage);
		const backend = yield* convexCloudBackend(targets.backend, inputs.runKey);
		return targets.web.kind === 'cloudflare'
			? yield* spine(stage, inputs, backend, cloudflareWeb(targets.web))
			: yield* spine(stage, inputs, backend, yield* dockerTarget(stage, targets.web));
	})
);
