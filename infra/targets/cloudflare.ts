import * as Cloudflare from '@alchemy.run/cloudflare';
import * as Command from 'alchemy/Command';
import * as Output from 'alchemy/Output';
import * as RemovalPolicy from 'alchemy/RemovalPolicy';
import * as Effect from 'effect/Effect';
import * as Redacted from 'effect/Redacted';
import {
	appRuntime,
	appWorkerRoutes,
	buildEnvFor,
	WEB_ARTIFACT,
	WEB_COMPATIBILITY,
	WEB_ROOT,
	webWorkerFiles,
	type AppStageInput,
	type RuntimeBindings
} from '../app.ts';
import type { CloudflareWeb, Stage } from '../stage.ts';
import type { BackendHandle } from './backend.ts';

const redactAll = (values: Record<string, string>) =>
	Object.fromEntries(Object.entries(values).map(([name, value]) => [name, Redacted.make(value)]));

export interface WebSpine {
	readonly appInput: Output.Output<AppStageInput>;
	readonly runtime: RuntimeBindings;
	readonly backend: Pick<BackendHandle<unknown>, 'url' | 'siteUrl'>;
}

export const cloudflareWeb = (stage: Pick<Stage, 'retain'>, web: CloudflareWeb) => ({
	build: (appInput: Output.Output<AppStageInput>, after: Output.Output<unknown>) =>
		Command.Build('WebBuild', {
			command: 'bun ../../infra/web-build.ts',
			cwd: WEB_ROOT,
			outdir: WEB_ARTIFACT.outdir,
			memo: false,
			env: Output.all(appInput, after).pipe(Output.map(([input]) => buildEnvFor(input)))
		}).pipe(Effect.map((build) => ({ artifact: build.outdir }))),
	publish: (
		built: { readonly artifact: Output.Output<string> },
		after: Output.Output<unknown>,
		spine: WebSpine
	) => {
		const published = Output.all(built.artifact, after);
		const files = webWorkerFiles(WEB_ROOT);
		return Cloudflare.Worker('Web', {
			name: web.workerName,
			main: published.pipe(Output.map(() => files.main)),
			bundle: false,
			assets: {
				directory: published.pipe(Output.map(() => files.assets)),
				runWorkerFirst: appWorkerRoutes()
			},
			compatibility: WEB_COMPATIBILITY,
			observability: { enabled: true, redactQueryString: true },
			env: {
				...spine.runtime.vars,
				...redactAll(spine.runtime.secrets),
				PUBLIC_CONVEX_URL: spine.backend.url,
				PUBLIC_CONVEX_SITE_URL: spine.backend.siteUrl,
				__VARLOCK_ENV: spine.appInput.pipe(
					Output.map((input) => Redacted.make(appRuntime(input).secrets.__VARLOCK_ENV ?? ''))
				),
				CF_VERSION_METADATA: Cloudflare.Workers.VersionMetadata()
			}
		}).pipe(
			RemovalPolicy.retain(stage.retain),
			Effect.map((worker) => ({ workerUrl: worker.url, versionId: worker.versionId }))
		);
	}
});
