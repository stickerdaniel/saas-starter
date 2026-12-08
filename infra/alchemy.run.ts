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
	WEB_ROOT,
	type AppStageInput
} from './app.ts';
import { gateEnv } from './credentials.ts';
import { stackInputs } from './inputs.ts';
import { PRODUCT, STACK_NAME } from './product.ts';
import { runKeyProps } from './run-key.ts';
import { resolveStage } from './stage.ts';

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

		const functions = yield* keep(
			Convex.Functions('Functions', {
				deployment,
				rootDir: prepare.hash.input.pipe(Output.map(() => BACKEND_ROOT)),
				memo: false,
				...(stage.outputTail !== undefined && { outputTail: stage.outputTail }),
				env: { SITE_URL: stage.origin, CAPABILITY_PROFILE: stage.build }
			})
		);

		const afterPush = yield* Command.Exec('AfterPush', {
			command: gates.afterPush,
			cwd: REPO_ROOT,
			memo: false,
			env: { ...env, RELEASE_FUNCTIONS_HASH: functions.hash }
		});

		const runtime = appRuntime(base);
		const convex = Output.all(deployment.url, deployment.siteUrl).pipe(
			Output.map(([url, siteUrl]) => ({ ...base, convex: { url, siteUrl } }))
		);

		const web = yield* keep(
			Cloudflare.Website.SvelteKit('Web', {
				name: stage.workerName,
				rootDir: WEB_ROOT,
				compatibility: { date: PRODUCT.compatibilityDate, flags: ['nodejs_compat'] },
				assets: { runWorkerFirst: appWorkerRoutes() },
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
				},
				buildEnv: Output.all(convex, afterPush.hash.input).pipe(
					Output.map(([input]) => buildEnvFor(input))
				),
				afterBuild: 'bun run postbuild',
				minify: true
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
