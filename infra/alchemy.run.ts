import * as Cloudflare from '@alchemy.run/cloudflare';
import * as Convex from '@alchemy.run/convex';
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
import { cloudflareWeb, type WebHandle } from './targets/cloudflare.ts';
import { convexCloudBackend, type BackendHandle } from './targets/convex-cloud.ts';

const spine = (stage: Stage, inputs: StackInputs, backend: BackendHandle, web: WebHandle) =>
	Effect.gen(function* () {
		const keep = <A, R>(resource: Effect.Effect<A, never, R>) =>
			stage.retain ? resource.pipe(RemovalPolicy.retain()) : resource;
		const base = { build: stage.build, origin: stage.origin, sha: inputs.sha };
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

		const build = yield* web.build(appInput, prepare.hash.input);

		const functions = yield* keep(
			Convex.Functions(
				'Functions',
				functionsProps(
					stage,
					backend.functionsTarget,
					build.outdir.pipe(Output.map(() => BACKEND_ROOT))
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
			web.publish(build.outdir, afterPush.hash.input, { appInput, runtime, backend })
		);

		return {
			siteUrl: stage.origin,
			workerUrl: published.url,
			versionId: published.versionId,
			convexUrl: backend.url,
			convexSiteUrl: backend.siteUrl,
			sha: inputs.sha
		};
	});

export default Alchemy.Stack(
	STACK_NAME,
	{
		providers: Layer.mergeAll(Cloudflare.providers(), Convex.providers()),
		state: Cloudflare.state()
	},
	Effect.gen(function* () {
		const inputs = stackInputs(process.env);
		const stage = resolveStage(yield* Alchemy.Stage, process.env, appOrigin);
		const targets = deployableTargets(stage);
		const backend = yield* convexCloudBackend(targets.backend, inputs.runKey);
		return yield* spine(stage, inputs, backend, cloudflareWeb(targets.web));
	})
);
