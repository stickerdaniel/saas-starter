import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { makeSourceContext, resolveSource } from '@alchemy.run/cloudflare/Workers/Source';
import type { WorkerProps } from '@alchemy.run/cloudflare/Workers/Worker';
import { NodeServices } from '@effect/platform-node';
import { Artifacts, createArtifactStore, makeScopedArtifacts } from 'alchemy/Artifacts';
import * as Effect from 'effect/Effect';

const WEB_NODE_MODULES = path.resolve(import.meta.dir, '../../apps/web/node_modules');
const FIXTURES = path.resolve(import.meta.dir, '../.kit-fixtures');

export interface KitBuildOptions {
	readonly afterBuild?: string;
	readonly minify?: boolean;
}

export async function makeKitProject(): Promise<string> {
	await fs.mkdir(FIXTURES, { recursive: true });
	const root = await fs.mkdtemp(path.join(FIXTURES, 'kit-'));
	const files: Record<string, string> = {
		'package.json': JSON.stringify({ name: 'kit-fixture', private: true, type: 'module' }),
		'src/app.html':
			'<!doctype html><html><head>%sveltekit.head%</head><body><div>%sveltekit.body%</div></body></html>',
		'src/routes/+page.svelte': '<h1>fixture</h1>',
		'src/routes/probe/+server.js':
			'export const GET = ({ url }) => {\n\tconst requestedPathnameMarker = url.pathname;\n\treturn new Response(requestedPathnameMarker);\n};\n'
	};
	for (const [file, content] of Object.entries(files)) {
		await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
		await fs.writeFile(path.join(root, file), content);
	}
	const nodeModules = path.join(root, 'node_modules');
	await fs.mkdir(nodeModules);
	for (const entry of await fs.readdir(WEB_NODE_MODULES)) {
		if (entry.startsWith('$') || entry.startsWith('.vite')) continue;
		await fs.symlink(path.join(WEB_NODE_MODULES, entry), path.join(nodeModules, entry));
	}
	return root;
}

export function buildKitProject(rootDir: string, options: KitBuildOptions) {
	const props: WorkerProps = {
		source: {
			provider: '@alchemy.run/frontend-frameworks/sveltekit/source',
			devMode: 'server',
			rootDir,
			options
		}
	};
	const ctx = makeSourceContext({
		id: 'Web',
		fqn: 'Web',
		workerName: 'kit-fixture',
		props,
		compatibility: { date: '2026-03-31', flags: ['nodejs_compat'] },
		stack: { name: 'fixture', stage: 'test' }
	});
	return Effect.runPromise(
		Effect.gen(function* () {
			const source = yield* resolveSource(props);
			return yield* source.build(ctx);
		}).pipe(
			Effect.provideService(Artifacts, makeScopedArtifacts(createArtifactStore(), 'test')),
			Effect.provide(NodeServices.layer),
			Effect.scoped
		)
	);
}
