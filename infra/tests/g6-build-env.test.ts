import { afterAll, describe, expect, it } from 'bun:test';
import * as Effect from 'effect/Effect';
import * as Redacted from 'effect/Redacted';
import { makeKitProject, svelteKitWorkerProps } from './kit-build.ts';
import { envProbe, removeTempDirs } from './temp-dirs.ts';
import { reconcileUntilUpload } from './worker-build.ts';

afterAll(removeTempDirs);

type SourceEnvProps = {
	readonly env: Record<string, unknown>;
	readonly buildEnv?: Record<string, unknown>;
};

const { resolveSourceEnv } =
	(await import('@alchemy.run/cloudflare/Workers/BuildEnv')) as unknown as {
		resolveSourceEnv: (
			props: SourceEnvProps,
			selfUrl: string | undefined
		) => Effect.Effect<Record<string, unknown>>;
	};

const RUNTIME = {
	G6_FIXTURE_API_URL: 'https://runtime.example',
	G6_FIXTURE_SECRET: Redacted.make('runtime-secret')
};

async function buildThroughProvider(buildEnv?: Record<string, string | Redacted.Redacted<string>>) {
	const rootDir = await makeKitProject();
	const probe = await envProbe(['G6_FIXTURE_API_URL', 'G6_FIXTURE_SECRET', 'G6_FIXTURE_TOKEN']);
	const props = await svelteKitWorkerProps({
		name: 'kit-fixture',
		rootDir,
		afterBuild: probe.command
	});
	const { metadataHashInputs } = await reconcileUntilUpload({
		...props,
		env: RUNTIME,
		...(buildEnv && { buildEnv })
	});
	return {
		child: await probe.read(),
		metadata: metadataHashInputs.map((input) => input.metadata)
	};
}

describe('G6 WorkerProvider builds the source with buildEnv', () => {
	it('builds with the literals of env without buildEnv', async () => {
		const { child, metadata } = await buildThroughProvider();
		expect(child).toMatchObject({
			G6_FIXTURE_API_URL: 'https://runtime.example',
			G6_FIXTURE_SECRET: 'runtime-secret'
		});
		expect(metadata).toHaveLength(1);
		expect(metadata[0]).not.toHaveProperty('buildEnv');
	}, 120_000);

	it('builds with buildEnv in place of the literals of env and hashes it', async () => {
		const { child, metadata } = await buildThroughProvider({
			G6_FIXTURE_API_URL: 'https://build.example',
			G6_FIXTURE_TOKEN: Redacted.make('build-token')
		});
		expect(child).toMatchObject({
			G6_FIXTURE_API_URL: 'https://build.example',
			G6_FIXTURE_TOKEN: 'build-token'
		});
		expect(child).not.toHaveProperty('G6_FIXTURE_SECRET');
		expect(metadata).toHaveLength(1);
		expect(metadata[0]?.buildEnv).toEqual({
			G6_FIXTURE_API_URL: 'https://build.example',
			G6_FIXTURE_TOKEN: 'build-token'
		});
	}, 120_000);
});

describe('G6 resolveSourceEnv keeps the bindings of env', () => {
	const kv = { type: 'kv_namespace' };
	const env = { API_URL: 'https://runtime.example', SECRET: Redacted.make('runtime'), KV: kv };

	it('without buildEnv', async () => {
		expect(await Effect.runPromise(resolveSourceEnv({ env }, undefined))).toEqual({
			API_URL: 'https://runtime.example',
			SECRET: 'runtime',
			KV: kv
		});
	});

	it('with buildEnv in place of the literals', async () => {
		const buildEnv = { API_URL: 'https://build.example', TOKEN: Redacted.make('build') };
		expect(await Effect.runPromise(resolveSourceEnv({ env, buildEnv }, undefined))).toEqual({
			API_URL: 'https://build.example',
			TOKEN: 'build',
			KV: kv
		});
	});
});
