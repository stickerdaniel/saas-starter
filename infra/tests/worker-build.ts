import { CloudflareEnvironment, Credentials } from '@alchemy.run/cloudflare';
import type { Worker, WorkerProps } from '@alchemy.run/cloudflare/Workers/Worker';
import { LiveWorkerProvider } from '@alchemy.run/cloudflare/Workers/WorkerProvider';
import { NodeServices } from '@effect/platform-node';
import * as Provider from 'alchemy/Provider';
import { Stack } from 'alchemy/Stack';
import { spyOn } from 'bun:test';
import * as Effect from 'effect/Effect';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as Layer from 'effect/Layer';
import * as Redacted from 'effect/Redacted';

const SCRIPT_NOT_FOUND = { code: 10007, message: 'workers.api.error.script_not_found' };
const UPLOAD_REFUSED = { code: 10021, message: 'the fake API stops before any upload' };

const answer = (status: number, error: { code: number; message: string }) =>
	Response.json({ success: false, errors: [error], messages: [], result: null }, { status });

export interface WorkerBuild {
	readonly requests: readonly string[];
	readonly metadataHashInputs: ReadonlyArray<{ readonly metadata: Record<string, unknown> }>;
}

export async function reconcileUntilUpload(news: WorkerProps): Promise<WorkerBuild> {
	const requests: string[] = [];
	const hashed: string[] = [];
	let api: ReturnType<typeof Bun.serve> | undefined;
	let spy: ReturnType<typeof spyOn> | undefined;
	try {
		api = Bun.serve({
			hostname: '127.0.0.1',
			port: 0,
			fetch(request) {
				const { pathname } = new URL(request.url);
				requests.push(`${request.method} ${pathname}`);
				return request.method === 'GET' && pathname.endsWith('/settings')
					? answer(404, SCRIPT_NOT_FOUND)
					: answer(400, UPLOAD_REFUSED);
			}
		});
		const digest = crypto.subtle.digest.bind(crypto.subtle);
		spy = spyOn(crypto.subtle, 'digest').mockImplementation(async (algorithm, data) => {
			hashed.push(new TextDecoder().decode(data as ArrayBuffer));
			return digest(algorithm, data);
		});
		const services = Layer.mergeAll(
			Layer.succeed(Stack, {
				name: 'fixture',
				stage: 'test',
				resources: {},
				bindings: {},
				actions: {}
			}),
			Layer.succeed(
				CloudflareEnvironment,
				Effect.succeed({
					type: 'apiToken' as const,
					apiToken: Redacted.make('fake-api-token'),
					accountId: 'fake-account',
					source: { type: 'env' as const }
				})
			),
			Layer.succeed(
				Credentials,
				Effect.succeed({
					type: 'apiToken' as const,
					apiToken: Redacted.make('fake-api-token'),
					apiBaseUrl: `http://127.0.0.1:${api.port}/client/v4`
				})
			),
			FetchHttpClient.layer,
			NodeServices.layer
		);
		const failure = await Effect.runPromise(
			Effect.gen(function* () {
				const provider = yield* Provider.Provider<Worker>('Cloudflare.Worker');
				return yield* provider.reconcile({
					id: 'Web',
					fqn: 'Web',
					news,
					olds: undefined,
					bindings: [],
					output: undefined,
					session: { note: () => Effect.void },
					protected: false
				} as unknown as Parameters<typeof provider.reconcile>[0]);
			}).pipe(
				Effect.flip,
				Effect.provide(LiveWorkerProvider().pipe(Layer.provideMerge(services)))
			) as Effect.Effect<unknown>
		);
		if (!String((failure as { message?: string }).message).includes(UPLOAD_REFUSED.message))
			throw new Error(`The Worker failed before its upload: ${JSON.stringify(failure)}`);
	} finally {
		spy?.mockRestore();
		api?.stop(true);
	}
	return {
		requests,
		metadataHashInputs: hashed
			.filter((input) => input.startsWith('{"metadata":'))
			.map((input) => JSON.parse(input))
	};
}
