import * as Convex from '@alchemy.run/convex';
import * as SelfHosted from '@alchemy.run/convex/SelfHosted';
import * as Docker from '@alchemy.run/docker';
import { NodeServices } from '@effect/platform-node';
import { AlchemyContext } from 'alchemy/AlchemyContext';
import { ArtifactStore, createArtifactStore } from 'alchemy/Artifacts';
import * as Command from 'alchemy/Command';
import * as Output from 'alchemy/Output';
import { inMemoryState } from 'alchemy/State';
import { Stack } from 'alchemy/Stack';
import { Stage } from 'alchemy/Stage';
import { describe, expect, it } from 'bun:test';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { appOrigin } from '../app.ts';
import { resolveStage } from '../stage.ts';
import { externalConvex } from '../targets/convex-self-hosted.ts';
import { dockerWeb } from '../targets/docker.ts';

const ENV = {
	DEPLOY_DOCKER_ENDPOINT: 'unix:///var/run/docker.sock',
	DEPLOY_ORIGIN: 'http://localhost:8088',
	DEPLOY_WEB_IMAGE: `127.0.0.1:5000/saas-starter-selfhost-external-web@sha256:${'a'.repeat(64)}`,
	CONVEX_SELF_HOSTED_URL: 'http://172.17.0.1:3210',
	CONVEX_SELF_HOSTED_SITE_URL: 'http://172.17.0.1:3211',
	CONVEX_SELF_HOSTED_ADMIN_KEY: 'admin-key'
};

const unused = { kind: 'ProviderCollection', get: () => undefined, providers: {} } as const;

const layers = (stage: string) =>
	Layer.mergeAll(
		Layer.succeed(Docker.Providers, unused),
		Layer.succeed(Convex.Providers, unused),
		Layer.succeed(SelfHosted.Providers, unused),
		Command.providers()
	).pipe(
		Layer.provideMerge(
			Layer.mergeAll(
				NodeServices.layer,
				Layer.succeed(Stack, {
					name: 'saas-starter',
					stage,
					resources: {},
					bindings: {},
					actions: {}
				}),
				Layer.succeed(Stage, stage),
				Layer.succeed(AlchemyContext, { dotAlchemy: '.alchemy', dev: false, adopt: false }),
				Layer.sync(ArtifactStore, createArtifactStore)
			)
		)
	);

describe('prebuilt web image order', () => {
	it('checks the image after Prepare and pushes the functions only after the check', async () => {
		const stage = resolveStage('selfhost-external', ENV, appOrigin);
		const upstream = (props: unknown) => Object.keys(Output.upstreamAny(props));
		const order = await Effect.runPromise(
			Effect.gen(function* () {
				if (stage.web.kind !== 'docker' || stage.backend.kind !== 'selfHosted')
					throw new Error('selfhost-external is a docker stage with a self-hosted backend');
				if (stage.backend.form !== 'external')
					throw new Error('selfhost-external runs an external backend');
				const prepare = yield* Command.Exec('Prepare', { command: 'true', memo: false });
				const web = dockerWeb(stage, stage.web, {
					engine: Output.literal('engine'),
					net: Output.literal('net')
				});
				const built = yield* web.build(
					Output.literal({ build: stage.build, origin: stage.origin, sha: 'a'.repeat(40) }),
					prepare.hash.input
				);
				const backend = externalConvex(stage, stage.backend);
				const pushed = yield* backend.functions(
					built.artifact.pipe(Output.map(() => 'packages/backend'))
				);
				return {
					check: upstream(Output.upstreamAny(built.artifact).WebImage?.Props),
					functions: upstream(pushed.Props)
				};
			}).pipe(Effect.provide(layers(stage.name)))
		);
		expect(order).toEqual({ check: ['Prepare'], functions: ['WebImage'] });
	});
});

describe('web image built on the engine', () => {
	it('names the service image by its ID, which no registry is asked for', async () => {
		const { DEPLOY_WEB_IMAGE: _prebuilt, ...env } = ENV;
		const stage = resolveStage('selfhost-external', env, appOrigin);
		const imageId = `sha256:${'b'.repeat(64)}`;
		const image = await Effect.runPromise(
			Effect.gen(function* () {
				if (stage.web.kind !== 'docker') throw new Error('selfhost-external is a docker stage');
				const built = yield* dockerWeb(stage, stage.web, {
					engine: Output.literal('engine'),
					net: Output.literal('net')
				}).build(
					Output.literal({ build: stage.build, origin: stage.origin, sha: 'a'.repeat(40) }),
					Output.literal('')
				);
				return yield* Output.evaluate(built.image, {
					WebImage: { imageRef: 'saas-starter-selfhost-external-web:aaaaaaa', imageId }
				});
			}).pipe(Effect.provide(layers(stage.name)), Effect.provide(inMemoryState()))
		);
		expect(image).toEqual({ imageRef: imageId });
	});

	it('leaves the tag of the serving image alone when the same commit builds again', async () => {
		const { DEPLOY_WEB_IMAGE: _prebuilt, ...env } = ENV;
		const stage = resolveStage('selfhost-external', env, appOrigin);
		const builtTag = () =>
			Effect.runPromise(
				Effect.gen(function* () {
					if (stage.web.kind !== 'docker') throw new Error('selfhost-external is a docker stage');
					const built = yield* dockerWeb(stage, stage.web, {
						engine: Output.literal('engine'),
						net: Output.literal('net')
					}).build(
						Output.literal({ build: stage.build, origin: stage.origin, sha: 'a'.repeat(40) }),
						Output.literal('')
					);
					const image = Output.upstreamAny(built.artifact).WebImage;
					if (!image) throw new Error('The engine build declares WebImage');
					return yield* Output.evaluate((image.Props as Docker.ImageProps).tag, {});
				}).pipe(Effect.provide(layers(stage.name)), Effect.provide(inMemoryState()))
			);
		const serving = await builtTag();
		expect(await builtTag()).not.toBe(serving);
	});
});
