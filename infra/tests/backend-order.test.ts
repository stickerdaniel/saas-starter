import * as Convex from '@alchemy.run/convex';
import * as SelfHosted from '@alchemy.run/convex/SelfHosted';
import * as Docker from '@alchemy.run/docker';
import { NodeServices } from '@effect/platform-node';
import { AlchemyContext } from 'alchemy/AlchemyContext';
import { ArtifactStore, createArtifactStore } from 'alchemy/Artifacts';
import * as Command from 'alchemy/Command';
import { Stack } from 'alchemy/Stack';
import { Stage } from 'alchemy/Stage';
import * as Output from 'alchemy/Output';
import { describe, expect, it } from 'bun:test';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { appOrigin } from '../app.ts';
import { resolveStage } from '../stage.ts';
import { managedConvex } from '../targets/convex-self-hosted.ts';
import { dockerInfrastructure } from '../targets/docker.ts';

const ENV = {
	DEPLOY_DOCKER_ENDPOINT: 'unix:///var/run/docker.sock',
	DEPLOY_ORIGIN: 'http://172.17.0.1:8080',
	CONVEX_SELF_HOSTED_URL: 'http://172.17.0.1:3210',
	CONVEX_SELF_HOSTED_SITE_URL: 'http://172.17.0.1:3211',
	CONVEX_INSTANCE_SECRET: 'c'.repeat(64)
};

const unused = { kind: 'ProviderCollection', get: () => undefined, providers: {} } as const;

describe('managed backend order', () => {
	it('pushes the functions only after the backend is ready and its key is minted', async () => {
		const stage = resolveStage('selfhost', ENV, appOrigin);
		const spec = {
			name: 'saas-starter',
			stage: stage.name,
			resources: {},
			bindings: {},
			actions: {}
		};
		const upstream = await Effect.runPromise(
			Effect.gen(function* () {
				if (stage.web.kind !== 'docker' || stage.backend.kind !== 'selfHosted')
					throw new Error('selfhost is a docker stage with a self-hosted backend');
				if (stage.backend.form !== 'managed') throw new Error('selfhost runs a managed backend');
				const infra = yield* dockerInfrastructure(stage, stage.web);
				const backend = yield* managedConvex(stage, stage.backend, infra);
				const functions = yield* backend.functions(Output.literal('packages/backend'));
				return Object.keys(Output.upstreamAny(functions.Props));
			}).pipe(
				Effect.provide(
					Layer.mergeAll(
						Layer.succeed(Docker.Providers, unused),
						Layer.succeed(Convex.Providers, unused),
						Layer.succeed(SelfHosted.Providers, unused),
						Command.providers()
					).pipe(
						Layer.provideMerge(
							Layer.mergeAll(
								NodeServices.layer,
								Layer.succeed(Stack, spec),
								Layer.succeed(Stage, stage.name),
								Layer.succeed(AlchemyContext, { dotAlchemy: '.alchemy', dev: false, adopt: false }),
								Layer.sync(ArtifactStore, createArtifactStore)
							)
						)
					)
				)
			)
		);
		expect(upstream).toEqual(expect.arrayContaining(['BackendReady', 'AdminKey']));
	});
});
