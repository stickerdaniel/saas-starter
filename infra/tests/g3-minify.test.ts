import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { makeCloudflareTarget } from '@alchemy.run/frontend-frameworks/sveltekit/cloudflare';
import { NodeServices } from '@effect/platform-node';
import { afterAll, describe, expect, it } from 'bun:test';
import * as Effect from 'effect/Effect';
import { removeTempDirs, tempDir } from './temp-dirs.ts';

afterAll(removeTempDirs);

const finishedEntry = async (minify?: boolean) => {
	const root = await tempDir('alchemy-g3-');
	await fs.writeFile(
		path.join(root, 'entry.js'),
		`export default {\n  fetch(request) {\n    const requestedPathname = new URL(request.url).pathname;\n    return new Response(requestedPathname);\n  },\n};\n`
	);
	const target = makeCloudflareTarget({ minify } as Parameters<typeof makeCloudflareTarget>[0]);
	const output = await Effect.runPromise(
		target.finish!(
			{ clientDirectory: undefined, serverModules: undefined, externalWorkspaces: new Set() },
			{ root, entry: path.join(root, 'entry.js') }
		).pipe(Effect.provide(NodeServices.layer)) as unknown as Effect.Effect<{
			serverModules?: ReadonlyArray<{ content: unknown }>;
		}>
	);
	const content = output.serverModules?.[0]?.content;
	expect(typeof content).toBe('string');
	return content as string;
};

describe('G3 makeCloudflareTarget finishing pass', () => {
	it('keeps the Worker bundle readable by default', async () => {
		expect(await finishedEntry()).toContain('requestedPathname');
	});

	it('minifies the Worker bundle with minify: true', async () => {
		const entry = await finishedEntry(true);
		expect(entry).toMatch(/export\s*\{[^}]*as default/);
		expect(entry).toContain('fetch(');
		expect(entry).not.toContain('requestedPathname');
	});
});
