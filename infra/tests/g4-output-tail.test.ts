import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { Functions } from '@alchemy.run/convex/Functions';
import { FunctionsProvider } from '@alchemy.run/convex/Functions';
import { NodeServices } from '@effect/platform-node';
import * as Provider from 'alchemy/Provider';
import { afterAll, afterEach, describe, expect, it } from 'bun:test';
import * as Effect from 'effect/Effect';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as Layer from 'effect/Layer';
import * as Redacted from 'effect/Redacted';
import { type FakeConvex, fakeConvex } from './fake-convex.ts';
import { removeTempDirs, tempDir } from './temp-dirs.ts';

afterAll(removeTempDirs);

const DOCUMENT = 'Document failed the schema: { email: "ada@example.com" }';

const appWithFailingCli = async (lines: readonly string[] = [DOCUMENT, 'line 1', 'line 2']) => {
	const rootDir = await tempDir('alchemy-convex-cli-');
	const cli = path.join(rootDir, 'node_modules/.bin/convex');
	await fs.mkdir(path.dirname(cli), { recursive: true });
	const echoes = lines.map((line) => `echo '${line}'`).join('\n');
	await fs.writeFile(cli, `#!/bin/sh\n${echoes}\nexit 1\n`, { mode: 0o755 });
	return rootDir;
};

const numbered = (from: number, to: number) =>
	Array.from({ length: to - from + 1 }, (_, index) => `line ${from + index}`);

let convex: FakeConvex | undefined;
afterEach(() => {
	convex?.stop();
	convex = undefined;
});

const failedPush = (rootDir: string, outputTail?: number) => {
	convex ??= fakeConvex((route) =>
		route.endsWith('/list_environment_variables')
			? { status: 200, body: { environmentVariables: {} } }
			: { status: 200, body: {} }
	);
	const url = convex.url;
	return Effect.runPromise(
		Effect.gen(function* () {
			const provider = yield* Provider.Provider<Functions>('Convex.Functions');
			return yield* provider.reconcile({
				fqn: 'Functions',
				news: {
					backend: { url, adminKey: Redacted.make('self-hosted-admin-key') },
					rootDir,
					env: {},
					memo: false,
					outputTail
				},
				output: undefined,
				session: { note: () => Effect.void }
			} as unknown as Parameters<typeof provider.reconcile>[0]);
		}).pipe(
			Effect.flip,
			Effect.provide(FunctionsProvider().pipe(Layer.provide(NodeServices.layer))),
			Effect.provide(FetchHttpClient.layer)
		) as Effect.Effect<{ _tag: string; message: string; exitCode?: number; outputTail?: string }>
	);
};

describe('G4 Convex.Functions outputTail', () => {
	it('keeps the last 20 lines by default', async () => {
		const lines = [...numbered(1, 5), DOCUMENT, ...numbered(7, 25)];
		const failed = await failedPush(await appWithFailingCli(lines));
		expect(failed).toMatchObject({ _tag: 'CodePushFailed', exitCode: 1 });
		expect(failed.outputTail).toBe(lines.slice(-20).join('\n'));
		expect(failed.message).toContain('ada@example.com');
		expect(failed.message).not.toContain('line 5\n');
	});

	it('keeps the given number of lines', async () => {
		const failed = await failedPush(await appWithFailingCli(), 2);
		expect(failed.outputTail).toBe('line 1\nline 2');
		expect(failed.message).not.toContain('ada@example.com');
	});

	it('keeps no CLI line with outputTail 0', async () => {
		const failed = await failedPush(await appWithFailingCli(), 0);
		expect(failed).toMatchObject({ _tag: 'CodePushFailed', exitCode: 1, outputTail: '' });
		expect(failed.message).toBe('convex deploy failed with exit code 1.');
	});
});
