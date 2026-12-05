import { describe, expect, it } from 'bun:test';
import * as Effect from 'effect/Effect';
import * as Redacted from 'effect/Redacted';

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

const kv = { type: 'kv_namespace' };
const env = { API_URL: 'https://runtime.example', SECRET: Redacted.make('runtime'), KV: kv };

describe('G6 resolveSourceEnv', () => {
	it('builds with the literals of env', async () => {
		expect(await Effect.runPromise(resolveSourceEnv({ env }, undefined))).toEqual({
			API_URL: 'https://runtime.example',
			SECRET: 'runtime',
			KV: kv
		});
	});

	it('builds with buildEnv in place of the literals of env, keeping bindings', async () => {
		const buildEnv = { API_URL: 'https://build.example', TOKEN: Redacted.make('build') };
		expect(await Effect.runPromise(resolveSourceEnv({ env, buildEnv }, undefined))).toEqual({
			API_URL: 'https://build.example',
			TOKEN: 'build',
			KV: kv
		});
	});
});
