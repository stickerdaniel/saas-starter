import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'bun:test';
import { buildKitProject, makeKitProject } from './kit-build.ts';
import { removeTempDirs } from './temp-dirs.ts';

afterAll(removeTempDirs);

describe('SvelteKit source build in the child process', () => {
	it('G2: afterBuild runs in the project root after the build, and its file uploads', async () => {
		const root = await makeKitProject();
		const out = await buildKitProject(root, {
			afterBuild: `node -e "require('fs').writeFileSync('.svelte-kit/cloudflare/after-build.txt', require('fs').existsSync('.svelte-kit/cloudflare/_app') ? 'after the build' : 'before the build')"`
		});
		expect(out.assets?.manifest['/after-build.txt']).toBeDefined();
		expect(
			await fs.readFile(path.join(root, '.svelte-kit/cloudflare/after-build.txt'), 'utf8')
		).toBe('after the build');
	}, 120_000);

	it('G2: a non-zero afterBuild exit fails the build', async () => {
		const root = await makeKitProject();
		await expect(
			buildKitProject(root, { afterBuild: `node -e "process.exit(3)"` })
		).rejects.toThrow('exited with code 3');
	}, 120_000);
});
