import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'bun:test';
import * as Redacted from 'effect/Redacted';
import { makeKitProject, svelteKitWorkerProps } from './kit-build.ts';
import { reconcileUntilUpload } from './worker-build.ts';

const RUNTIME = { API_URL: 'https://runtime.example', SECRET: Redacted.make('runtime-secret') };

async function buildThroughProvider(buildEnv?: Record<string, string | Redacted.Redacted<string>>) {
	const rootDir = await makeKitProject();
	const dump = path.join(rootDir, 'build-env.json');
	const props = await svelteKitWorkerProps({
		name: 'kit-fixture',
		rootDir,
		afterBuild: `node -e "require('fs').writeFileSync('${dump}', JSON.stringify(process.env))"`
	});
	const { metadataHashInputs } = await reconcileUntilUpload({
		...props,
		env: RUNTIME,
		...(buildEnv && { buildEnv })
	});
	return {
		child: JSON.parse(await fs.readFile(dump, 'utf8')) as Record<string, string>,
		metadata: metadataHashInputs.map((input) => input.metadata)
	};
}

describe('G6 WorkerProvider builds the source with buildEnv', () => {
	it('builds with the literals of env without buildEnv', async () => {
		const { child, metadata } = await buildThroughProvider();
		expect(child).toMatchObject({ API_URL: 'https://runtime.example', SECRET: 'runtime-secret' });
		expect(metadata).toHaveLength(1);
		expect(metadata[0]).not.toHaveProperty('buildEnv');
	}, 120_000);

	it('builds with buildEnv in place of the literals of env and hashes it', async () => {
		const { child, metadata } = await buildThroughProvider({
			API_URL: 'https://build.example',
			TOKEN: Redacted.make('build-token')
		});
		expect(child).toMatchObject({ API_URL: 'https://build.example', TOKEN: 'build-token' });
		expect(child).not.toHaveProperty('SECRET');
		expect(metadata).toHaveLength(1);
		expect(metadata[0]?.buildEnv).toEqual({
			API_URL: 'https://build.example',
			TOKEN: 'build-token'
		});
	}, 120_000);
});
