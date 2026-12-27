import * as Cloudflare from '@alchemy.run/cloudflare';
import * as Convex from '@alchemy.run/convex';
import * as SelfHosted from '@alchemy.run/convex/SelfHosted';
import * as Docker from '@alchemy.run/docker';
import { NodeServices } from '@effect/platform-node';
import { AlchemyContext } from 'alchemy/AlchemyContext';
import { ArtifactStore, createArtifactStore } from 'alchemy/Artifacts';
import * as Command from 'alchemy/Command';
import * as Output from 'alchemy/Output';
import type { ResourceLike } from 'alchemy/Resource';
import { Stack } from 'alchemy/Stack';
import { Stage } from 'alchemy/Stage';
import { describe, expect, it } from 'bun:test';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { stageResources } from '../alchemy.run.ts';
import { PRODUCT, type Product, type WebKind } from '../product.ts';
import { resolveStage } from '../stage.ts';

const ENV = {
	DEPLOY_DOCKER_ENDPOINT: 'host=ssh://deploy@one.example.test',
	DEPLOY_ORIGIN: 'https://app.example.test',
	SITE_URL: 'https://app.example.test',
	WORKERS_SUBDOMAIN: 'zone',
	CONVEX_SELF_HOSTED_URL: 'https://api.example.test',
	CONVEX_SELF_HOSTED_SITE_URL: 'https://actions.example.test',
	CONVEX_SELF_HOSTED_ADMIN_KEY: 'admin-key',
	CONVEX_INSTANCE_SECRET: 'd'.repeat(64),
	CONVEX_PROJECT_ID: '7',
	DEPLOY_PREVIEW_ORIGIN: 'https://example-previews.dev'
};

const unused = { kind: 'ProviderCollection', get: () => undefined, providers: {} } as const;

const product = (web: WebKind): Product => {
	const hosting = { web, backend: 'selfHosted' } as const;
	return {
		...PRODUCT,
		hosting: { production: hosting, preview: hosting },
		backend: { ...PRODUCT.backend, form: 'external' }
	};
};

const declared = async (name: string, web: WebKind) => {
	const stage = resolveStage(name, ENV, (_kind, url) => url, product(web));
	const resources: Record<string, ResourceLike> = {};
	await Effect.runPromise(
		stageResources(stage, {
			sha: 'a'.repeat(40),
			runKey: { name: 'unused', expiresAt: 0 }
		}).pipe(
			Effect.provide(
				Layer.mergeAll(
					Layer.succeed(Cloudflare.Providers, unused),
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
								stage: stage.name,
								resources,
								bindings: {},
								actions: {}
							}),
							Layer.succeed(Stage, stage.name),
							Layer.succeed(AlchemyContext, { dotAlchemy: '.alchemy', dev: false, adopt: false }),
							Layer.sync(ArtifactStore, createArtifactStore)
						)
					)
				)
			)
		)
	);
	return Object.values(resources);
};

const removal = async (name: string, web: WebKind) =>
	Object.fromEntries(
		(await declared(name, web))
			.filter((resource) => ['Web', 'Functions'].includes(resource.LogicalId))
			.map((resource) => [resource.LogicalId, resource.RemovalPolicy])
	);

describe('removal of the released resources', () => {
	it('retains the Worker and the functions of a retained Cloudflare stage', async () => {
		expect(await removal('prod', 'cloudflare')).toEqual({ Web: 'retain', Functions: 'retain' });
	}, 120_000);

	it('destroys the Docker web service of a retained stage and retains its functions', async () => {
		expect(await removal('prod', 'docker')).toEqual({ Web: 'destroy', Functions: 'retain' });
	}, 120_000);

	it.each(['cloudflare', 'docker'] as const)(
		'destroys the %s web and the functions of a preview stage',
		async (web) => {
			expect(await removal('pr-1', web)).toEqual({ Web: 'destroy', Functions: 'destroy' });
		},
		120_000
	);

	it('retains the functions of a stage on a shared host, whose backend goes with them', async () => {
		expect(await removal('selfhost-pr-1', 'cloudflare')).toEqual({
			Web: 'destroy',
			Functions: 'retain'
		});
	}, 120_000);

	it.each(['selfhost', 'selfhost-external', 'selfhost-web'])(
		'destroys the web service and the functions of the rehearsal stage %s',
		async (name) => {
			expect(await removal(name, 'cloudflare')).toEqual({ Web: 'destroy', Functions: 'destroy' });
		},
		120_000
	);
});

describe('order of a release', () => {
	it.each(['cloudflare', 'docker'] as const)(
		'publishes the %s web only after the checks that follow the function push',
		async (kind) => {
			const resources = await declared('prod', kind);
			const web = resources.find((resource) => resource.LogicalId === 'Web');
			expect(Object.keys(Output.upstreamAny(web?.Props))).toContain('AfterPush');
		},
		120_000
	);
});
