import * as Cloudflare from '@alchemy.run/cloudflare';
import * as Convex from '@alchemy.run/convex';
import * as Alchemy from 'alchemy';
import * as Command from 'alchemy/Command';
import * as Output from 'alchemy/Output';
import * as RemovalPolicy from 'alchemy/RemovalPolicy';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Redacted from 'effect/Redacted';
import {
	appOrigin,
	appRuntime,
	appWorkerRoutes,
	BACKEND_ROOT,
	buildEnvFor,
	gateCommands,
	REPO_ROOT,
	WEB_ARTIFACT,
	WEB_COMPATIBILITY,
	WEB_ROOT,
	webWorkerFiles,
	type AppStageInput
} from './app.ts';
import { gateEnv } from './credentials.ts';
import { stackInputs } from './inputs.ts';
import { STACK_NAME } from './product.ts';
import { runKeyProps } from './run-key.ts';
import { functionsProps, resolveStage } from './stage.ts';

const redactAll = (values: Record<string, string>) =>
	Object.fromEntries(Object.entries(values).map(([name, value]) => [name, Redacted.make(value)]));

export default Alchemy.Stack(
	STACK_NAME,
	{
		providers: Layer.mergeAll(Cloudflare.providers(), Convex.providers()),
		state: Cloudflare.state()
	},
	Effect.gen(function* () {
		const inputs = stackInputs(process.env);
		const stage = resolveStage(yield* Alchemy.Stage, inputs.zone, appOrigin);
		const keep = <A, R>(resource: Effect.Effect<A, never, R>) =>
			stage.retain ? resource.pipe(RemovalPolicy.retain()) : resource;
		const base: AppStageInput = { build: stage.build, origin: stage.origin, sha: inputs.sha };

		const deployment = yield* Convex.Deployment('Backend', {
			project: { projectId: inputs.convexProjectId },
			...stage.convex
		});

		const runKey = yield* Convex.DeployKey('RunKey', runKeyProps(deployment, inputs.runKey));
		const gates = gateCommands(stage);
		const env = gateEnv(runKey.value);

		const prepare = yield* Command.Exec('Prepare', {
			command: gates.prepare,
			cwd: REPO_ROOT,
			memo: false,
			env
		});

		const runtime = appRuntime(base);
		const convex = Output.all(deployment.url, deployment.siteUrl).pipe(
			Output.map(([url, siteUrl]) => ({ ...base, convex: { url, siteUrl } }))
		);

		const webBuild = yield* Command.Build('WebBuild', {
			command: 'bun ../../infra/web-build.ts',
			cwd: WEB_ROOT,
			outdir: WEB_ARTIFACT.outdir,
			memo: false,
			env: Output.all(convex, prepare.hash.input).pipe(Output.map(([input]) => buildEnvFor(input)))
		});

		const functions = yield* keep(
			Convex.Functions(
				'Functions',
				functionsProps(stage, deployment, webBuild.outdir.pipe(Output.map(() => BACKEND_ROOT)))
			)
		);

		const afterPush = yield* Command.Exec('AfterPush', {
			command: gates.afterPush,
			cwd: REPO_ROOT,
			memo: false,
			env: { ...env, RELEASE_FUNCTIONS_HASH: functions.hash }
		});

		const published = Output.all(webBuild.outdir, afterPush.hash.input);
		const files = webWorkerFiles(WEB_ROOT);

		const web = yield* keep(
			Cloudflare.Worker('Web', {
				name: stage.workerName,
				main: published.pipe(Output.map(() => files.main)),
				bundle: false,
				assets: {
					directory: published.pipe(Output.map(() => files.assets)),
					runWorkerFirst: appWorkerRoutes()
				},
				compatibility: WEB_COMPATIBILITY,
				observability: { enabled: true, redactQueryString: true },
				env: {
					...runtime.vars,
					...redactAll(runtime.secrets),
					PUBLIC_CONVEX_URL: deployment.url,
					PUBLIC_CONVEX_SITE_URL: deployment.siteUrl,
					__VARLOCK_ENV: convex.pipe(
						Output.map((input) => Redacted.make(appRuntime(input).secrets.__VARLOCK_ENV ?? ''))
					),
					CF_VERSION_METADATA: Cloudflare.Workers.VersionMetadata()
				}
			})
		);

		return {
			siteUrl: stage.origin,
			workerUrl: web.url,
			versionId: web.versionId,
			convexUrl: deployment.url,
			convexSiteUrl: deployment.siteUrl,
			sha: inputs.sha
		};
	})
);
