import path from 'node:path';
import { fromToken } from '@alchemy.run/convex/Credentials';
import { type Functions, FunctionsProvider } from '@alchemy.run/convex/Functions';
import * as BunServices from '@effect/platform-bun/BunServices';
import { AlchemyContext } from 'alchemy/AlchemyContext';
import * as Provider from 'alchemy/Provider';
import { noopSession } from 'alchemy/Report';
import { Stack } from 'alchemy/Stack';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as Layer from 'effect/Layer';
import * as Redacted from 'effect/Redacted';
import { appOrigin, BACKEND_ROOT } from './app.ts';
import { INFRA_ROOT } from './deploy.ts';
import { required, zoneInputs } from './inputs.ts';
import { isRecord } from './probe.ts';
import { STACK_NAME } from './product.ts';
import { getJson } from './rehearsal.ts';
import { functionsProps, resolveStage } from './stage.ts';

const STAGE = 'prod';

async function defaultProduction(projectId: number, token: string) {
	const body = await getJson(
		`https://api.convex.dev/v1/projects/${projectId}/deployment?defaultProd=true`,
		token,
		'Convex'
	);
	if (!isRecord(body) || typeof body.name !== 'string' || typeof body.deploymentUrl !== 'string')
		throw new Error('The Convex project lists no default production deployment.');
	return { deploymentName: body.name, url: body.deploymentUrl };
}

async function pushWithDefaultTail(env: NodeJS.ProcessEnv) {
	const { zone, convexProjectId } = zoneInputs(env);
	const accessToken = required(env, 'CONVEX_ACCESS_TOKEN');
	const stage = resolveStage(STAGE, zone, appOrigin);
	const deployment = await defaultProduction(convexProjectId, accessToken);
	const news = functionsProps({ ...stage, outputTail: undefined }, deployment, BACKEND_ROOT);
	const push = Effect.gen(function* () {
		const provider = yield* Provider.Provider<Functions>('Convex.Functions');
		return yield* provider.reconcile({
			id: 'Functions',
			fqn: 'Functions',
			instanceId: 'provider-push',
			news,
			olds: news,
			output: {
				url: new URL(deployment.url).origin,
				envNames: Object.keys(news.env).toSorted(),
				hash: '',
				salt: Redacted.make('')
			},
			session: noopSession,
			bindings: []
		});
	});
	return Effect.runPromiseExit(
		push.pipe(
			Effect.provide(
				FunctionsProvider().pipe(
					Layer.provide(BunServices.layer),
					Layer.provideMerge(fromToken({ accessToken })),
					Layer.provideMerge(FetchHttpClient.layer)
				)
			),
			Effect.provideService(Stack, {
				name: STACK_NAME,
				stage: STAGE,
				resources: {},
				bindings: {},
				actions: {}
			}),
			Effect.provideService(AlchemyContext, {
				dotAlchemy: path.join(INFRA_ROOT, '.alchemy'),
				dev: false,
				adopt: false,
				updateStateStore: false
			})
		)
	);
}

if (import.meta.main) {
	process.exitCode = await pushWithDefaultTail(process.env).then(
		(exit) => {
			if (Exit.isSuccess(exit)) return 0;
			console.error(Cause.pretty(exit.cause));
			return 1;
		},
		(error: unknown) => {
			console.error(error instanceof Error ? error.message : String(error));
			return 1;
		}
	);
}
