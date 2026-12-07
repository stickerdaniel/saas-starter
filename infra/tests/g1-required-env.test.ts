import type { EnvironmentVariables } from '@alchemy.run/convex/EnvironmentVariables';
import { EnvironmentVariablesProvider } from '@alchemy.run/convex/EnvironmentVariables';
import type { Functions } from '@alchemy.run/convex/Functions';
import { FunctionsProvider } from '@alchemy.run/convex/Functions';
import { NodeServices } from '@effect/platform-node';
import * as Provider from 'alchemy/Provider';
import { afterEach, describe, expect, it } from 'bun:test';
import * as Effect from 'effect/Effect';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as Layer from 'effect/Layer';
import * as Redacted from 'effect/Redacted';
import { type FakeConvex, fakeConvex } from './fake-convex.ts';

const REFUSAL = {
	code: 'RequiredEnvironmentVariable',
	message:
		'Cannot delete required environment variables: REQUIRED_KEY. These are declared as required in the app definition.'
};

let convex: FakeConvex | undefined;
afterEach(() => {
	convex?.stop();
	convex = undefined;
});

const refuseDeletes = () => {
	convex = fakeConvex((path) =>
		path.endsWith('/update_environment_variables')
			? { status: 400, body: REFUSAL }
			: { status: 404, body: { code: 'NotFound', message: path } }
	);
	return convex;
};

const session = (notes: string[]) => ({
	note: (message: string) => Effect.sync(() => void notes.push(message))
});

const runDelete = <R extends EnvironmentVariables | Functions, RIn>(
	type: R['Type'],
	layer: Layer.Layer<Provider.Provider<R>, never, RIn>,
	input: unknown
) =>
	Effect.runPromise(
		Effect.gen(function* () {
			const provider = yield* Provider.Provider<R>(type);
			yield* provider.delete(input as Parameters<typeof provider.delete>[0]);
		}).pipe(
			Effect.provide(layer),
			Effect.provide(FetchHttpClient.layer)
		) as unknown as Effect.Effect<void>
	);

describe('G1 destroy leaves a variable the app definition requires', () => {
	it('Convex.EnvironmentVariables delete notes the refusal and succeeds', async () => {
		const { url, requests } = refuseDeletes();
		const notes: string[] = [];
		await runDelete('Convex.EnvironmentVariables', EnvironmentVariablesProvider(), {
			olds: { url, token: Redacted.make('admin-key'), env: {} },
			output: { managed: ['REQUIRED_KEY'], hash: 'h' },
			session: session(notes)
		});
		expect(requests.map((request) => request.path)).toEqual([
			'/api/v1/update_environment_variables'
		]);
		expect(requests.map((request) => request.body)).toEqual([
			{ changes: [{ name: 'REQUIRED_KEY', value: null }] }
		]);
		expect(notes).toEqual(['Left variables in place: the app definition requires them.']);
	});

	it('Convex.Functions delete notes the refusal and succeeds', async () => {
		const { url, requests } = refuseDeletes();
		const notes: string[] = [];
		await runDelete(
			'Convex.Functions',
			FunctionsProvider().pipe(Layer.provide(NodeServices.layer)),
			{
				olds: { backend: { url, adminKey: Redacted.make('admin-key') }, rootDir: '.', env: {} },
				output: { url, envNames: ['REQUIRED_KEY'], hash: 'h', salt: Redacted.make('s') },
				session: session(notes)
			}
		);
		expect(requests.map((request) => request.path)).toEqual([
			'/api/v1/update_environment_variables'
		]);
		expect(requests.map((request) => request.body)).toEqual([
			{ changes: [{ name: 'REQUIRED_KEY', value: null }] }
		]);
		expect(notes).toEqual(['Left variables in place: the app definition requires them.']);
	});
});
