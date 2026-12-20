import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Docker, dockerLive } from '@alchemy.run/docker';
import { NodeServices } from '@effect/platform-node';
import { afterAll, describe, expect, it } from 'bun:test';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { removeTempDirs, tempDir } from './temp-dirs.ts';

const SECRET = 'service-secret-sentinel';

interface Call {
	readonly args: readonly string[];
	readonly value: string | undefined;
}

async function recordedDocker() {
	const dir = await tempDir('docker-bin-');
	const log = path.join(dir, 'calls.jsonl');
	const bin = path.join(dir, 'docker');
	await fs.writeFile(
		bin,
		`#!${process.execPath}\nrequire('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), value: process.env.APP_SECRET }) + '\\n');\n`,
		{ mode: 0o755 }
	);
	const calls = async () =>
		(await fs.readFile(log, 'utf8'))
			.trim()
			.split('\n')
			.map((line) => JSON.parse(line) as Call);
	return { bin, calls };
}

afterAll(removeTempDirs);

describe('Docker service environment', () => {
	it('keeps each value off the command line and hands it to the CLI process', async () => {
		const docker = await recordedDocker();
		await Effect.runPromise(
			Effect.gen(function* () {
				const cli = yield* Docker;
				yield* cli.service.create({
					name: 'web',
					image: 'example:1',
					env: { APP_SECRET: SECRET }
				});
				yield* cli.service.update({
					id: 'web',
					image: 'example:2',
					'env-add': { APP_SECRET: SECRET }
				});
			}).pipe(
				Effect.provide(dockerLive({ bin: docker.bin }).pipe(Layer.provide(NodeServices.layer)))
			)
		);
		const calls = await docker.calls();
		expect(calls.map((call) => call.args.slice(0, 2))).toEqual([
			['service', 'create'],
			['service', 'update']
		]);
		for (const call of calls) {
			expect(call.args.join(' ')).not.toContain(SECRET);
			expect(call.args).toContain('APP_SECRET');
			expect(call.value).toBe(SECRET);
		}
	});
});
