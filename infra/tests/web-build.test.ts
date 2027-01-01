import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as Cloudflare from '@alchemy.run/cloudflare';
import { readAssets } from '@alchemy.run/cloudflare/Workers/Assets';
import { makeSourceContext, resolveSource } from '@alchemy.run/cloudflare/Workers/Source';
import { isWorker } from '@alchemy.run/cloudflare/Workers/Worker';
import { NodeServices } from '@effect/platform-node';
import { Artifacts, createArtifactStore, makeScopedArtifacts } from 'alchemy/Artifacts';
import { Stack, type StackSpec } from 'alchemy/Stack';
import { afterAll, describe, expect, it } from 'bun:test';
import * as Effect from 'effect/Effect';
import { WEB_ARTIFACT, WEB_COMPATIBILITY, WORKER_SIZE_LIMIT, webWorkerFiles } from '../app.ts';
import { makeKitProject } from './kit-build.ts';
import { removeTempDirs } from './temp-dirs.ts';

const WEB_BUILD = path.resolve(import.meta.dir, '../web-build.ts');
const ASSET_LIMIT = 25 * 1024 * 1024;

afterAll(removeTempDirs);

async function webBuild(postbuild: string, files: Record<string, string> = {}) {
	const root = await makeKitProject();
	for (const [file, content] of Object.entries(files))
		await fs.writeFile(path.join(root, file), content);
	await fs.writeFile(
		path.join(root, 'package.json'),
		JSON.stringify({ name: 'kit-fixture', private: true, type: 'module', scripts: { postbuild } })
	);
	const child = Bun.spawn([process.execPath, WEB_BUILD], {
		cwd: root,
		stdin: 'ignore',
		stdout: 'pipe',
		stderr: 'pipe'
	});
	const [stdout, stderr, exit] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited
	]);
	return { root, exit, output: `${stdout}${stderr}` };
}

const writeBytes = (file: string, bytes: number) =>
	`bun -e "require('fs').writeFileSync('${file}', Buffer.alloc(${bytes}))"`;

async function readTree(dir: string): Promise<Map<string, Buffer>> {
	const entries = await fs.readdir(dir, { recursive: true, withFileTypes: true });
	const files = entries
		.filter((entry) => entry.isFile() && !entry.name.endsWith('.map'))
		.map((entry) => path.join(entry.parentPath, entry.name));
	return new Map(
		await Promise.all(
			files.map(
				async (file) =>
					[path.relative(dir, file).split(path.sep).join('/'), await fs.readFile(file)] as const
			)
		)
	);
}

const digests = (files: Iterable<readonly [string, string | Uint8Array]>) =>
	Object.fromEntries(
		[...files].map(([name, content]) => [name, createHash('sha256').update(content).digest('hex')])
	);

async function publishedArtifact(root: string) {
	const stack: Omit<StackSpec, 'output'> = {
		name: 'fixture',
		stage: 'test',
		resources: {},
		bindings: {},
		actions: {}
	};
	const files = webWorkerFiles(root);
	const assets = { directory: files.assets };
	await Effect.runPromise(
		Cloudflare.Worker('Web', {
			name: 'kit-fixture',
			main: files.main,
			bundle: false,
			assets,
			compatibility: WEB_COMPATIBILITY
		}).pipe(Effect.asVoid, Effect.provideService(Stack, stack)) as Effect.Effect<void>
	);
	const web = stack.resources.Web;
	if (!isWorker(web)) throw new Error('Cloudflare.Worker declared no Worker.');
	const ctx = makeSourceContext({
		id: 'Web',
		fqn: 'Web',
		workerName: 'kit-fixture',
		props: web.Props,
		compatibility: WEB_COMPATIBILITY,
		stack: { name: 'fixture', stage: 'test' }
	});
	return Effect.runPromise(
		Effect.gen(function* () {
			const source = yield* resolveSource(web.Props);
			const output = yield* source.build(ctx);
			return {
				bundle: output.bundle,
				assets: output.assets ?? (source.ownsAssets ? undefined : yield* readAssets(assets))
			};
		}).pipe(
			Effect.provideService(Artifacts, makeScopedArtifacts(createArtifactStore(), 'test')),
			Effect.provide(NodeServices.layer),
			Effect.scoped
		)
	);
}

describe('web build before the Convex push', () => {
	it('leaves a minified Worker artifact that the published Worker uploads byte for byte', async () => {
		const { root, exit, output } = await webBuild('bun -e "process.exit(0)"');
		expect({ exit, output }).toMatchObject({ exit: 0 });

		const built = await readTree(path.dirname(path.join(root, WEB_ARTIFACT.serverEntry)));
		const code = [...built]
			.filter(([name]) => name.endsWith('.js'))
			.map(([, content]) => content.toString('utf8'))
			.join('\n');
		expect(code).toMatch(/export\s*\{[^}]*\bas GET\b/);
		expect(code).not.toContain('requestedPathnameMarker');

		const published = await publishedArtifact(root);
		const uploaded = (published.bundle?.files ?? []).map(
			(file) => [file.path, file.content] as const
		);
		expect(digests(uploaded)).toEqual(digests(built));
		expect(uploaded[0]?.[0]).toBe(path.basename(WEB_ARTIFACT.serverEntry));
		const assets = Object.keys(published.assets?.manifest ?? {});
		expect(assets.length).toBeGreaterThan(0);
		expect(assets).not.toContain('/_worker.js');
	}, 120_000);

	it('runs postbuild with NODE_ENV production', async () => {
		const { exit, output } = await webBuild(
			`bun -e "if (process.env.NODE_ENV !== 'production') process.exit(4)"`
		);
		expect({ exit, output }).toMatchObject({ exit: 0 });
	}, 120_000);

	it('names the reason when the Vite config refuses the build', async () => {
		const { exit, output } = await webBuild('bun -e "process.exit(0)"', {
			'vite.config.js': "throw new Error('the variables of this build disagree');\n"
		});
		expect(exit).not.toBe(0);
		expect(output).toContain('the variables of this build disagree');
	}, 120_000);

	it('fails when postbuild fails', async () => {
		const { exit, output } = await webBuild('bun -e "process.exit(3)"');
		expect(exit).not.toBe(0);
		expect(output).toContain('postbuild exited with code 3');
	}, 120_000);

	it('fails on an asset that Cloudflare refuses', async () => {
		const asset = `${WEB_ARTIFACT.clientDirectory}/too-large.bin`;
		const { exit, output } = await webBuild(writeBytes(asset, ASSET_LIMIT + 1));
		expect(exit).not.toBe(0);
		expect(output).toContain('too-large.bin is too large');
	}, 120_000);

	it('fails when the Worker modules reach the Cloudflare size limit', async () => {
		const module = `${path.dirname(WEB_ARTIFACT.serverEntry)}/padding.bin`;
		const { exit, output } = await webBuild(writeBytes(module, WORKER_SIZE_LIMIT));
		expect(exit).not.toBe(0);
		expect(output).toContain(`Cloudflare accepts less than ${WORKER_SIZE_LIMIT}`);
	}, 120_000);
});
