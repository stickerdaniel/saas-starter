import * as Convex from '@alchemy.run/convex';
import type * as Output from 'alchemy/Output';
import * as Effect from 'effect/Effect';
import { gateEnv } from '../credentials.ts';
import type { StackInputs } from '../inputs.ts';
import { runKeyProps } from '../run-key.ts';
import { functionsProps, type CloudBackend, type Stage } from '../stage.ts';

export const convexCloudBackend = (
	stage: Stage,
	backend: CloudBackend,
	runKey: StackInputs['runKey']
) =>
	Effect.gen(function* () {
		const deployment = yield* Convex.Deployment('Backend', {
			project: { projectId: backend.projectId },
			...backend.deployment
		});
		const key = yield* Convex.DeployKey('RunKey', runKeyProps(deployment, runKey));
		return {
			url: deployment.url,
			siteUrl: deployment.siteUrl,
			gateEnv: gateEnv(key.value),
			functions: (rootDir: Output.Output<string>) =>
				Convex.Functions('Functions', { deployment, ...functionsProps(stage, rootDir) })
		};
	});
