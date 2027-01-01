import { readAssets } from '@alchemy.run/cloudflare/Workers/Assets';
import { readPrebuiltWorkerBundle } from '@alchemy.run/cloudflare/Workers/Sources/Prebuilt';
import { make } from '@alchemy.run/frontend-frameworks/sveltekit';
import { makeCloudflareTarget } from '@alchemy.run/frontend-frameworks/sveltekit/cloudflare';
import { NodeServices } from '@effect/platform-node';
import * as Effect from 'effect/Effect';
import { WEB_COMPATIBILITY, WORKER_SIZE_LIMIT, webWorkerFiles } from './app.ts';

const build = (root: string) =>
	Effect.gen(function* () {
		const framework = yield* make({
			root,
			target: (config) => makeCloudflareTarget({ ...config, minify: true }),
			compatibilityDate: WEB_COMPATIBILITY.date,
			compatibilityFlags: WEB_COMPATIBILITY.flags
		});
		yield* framework.build({ root });
	});

const readArtifact = (root: string) => {
	const files = webWorkerFiles(root);
	return Effect.all({
		bundle: readPrebuiltWorkerBundle({ main: files.main }),
		assets: readAssets({ directory: files.assets })
	});
};

async function postbuild(root: string): Promise<void> {
	const code = await Bun.spawn(['bun', 'run', 'postbuild'], {
		cwd: root,
		env: { ...process.env, NODE_ENV: 'production' },
		stdio: ['ignore', 'inherit', 'inherit']
	}).exited;
	if (code !== 0) throw new Error(`postbuild exited with code ${code}.`);
}

async function main(root: string): Promise<void> {
	process.env.NODE_ENV = 'production';
	await Effect.runPromise(build(root).pipe(Effect.provide(NodeServices.layer)));
	await postbuild(root);
	const { bundle, assets } = await Effect.runPromise(
		readArtifact(root).pipe(Effect.provide(NodeServices.layer))
	);
	const bytes = bundle.files.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0);
	if (bytes >= WORKER_SIZE_LIMIT)
		throw new Error(
			`The Worker modules hold ${bytes} bytes; Cloudflare accepts less than ${WORKER_SIZE_LIMIT}.`
		);
	console.log(
		`Web artifact: ${bundle.files.length} modules, ${bytes} bytes, ${Object.keys(assets.manifest).length} assets.`
	);
}

if (import.meta.main) {
	await main(process.cwd()).catch((error: unknown) => {
		for (let reason: unknown = error; reason != null;) {
			console.error(reason instanceof Error ? reason.message : String(reason));
			reason = reason instanceof Error ? reason.cause : undefined;
		}
		process.exit(1);
	});
}
