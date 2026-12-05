import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'bun:test';
import { buildKitProject, makeKitProject } from './kit-build.ts';
import { removeTempDirs } from './temp-dirs.ts';

afterAll(removeTempDirs);

const serverCode = (out: Awaited<ReturnType<typeof buildKitProject>>) =>
	(out.bundle?.files ?? []).map((file) => String(file.content)).join('\n');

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

	it('G3: the Worker bundle stays readable by default', async () => {
		const root = await makeKitProject();
		expect(serverCode(await buildKitProject(root, {}))).toContain('requestedPathnameMarker');
	}, 120_000);

	it('G3: minify: true minifies the Worker bundle', async () => {
		const root = await makeKitProject();
		const out = await buildKitProject(root, { minify: true });
		expect(String(out.bundle?.files[0]?.content)).toMatch(/export\s*\{[^}]*\bas default\b/);
		expect(serverCode(out)).toMatch(/export\s*\{[^}]*\bas GET\b/);
		expect(serverCode(out)).not.toContain('requestedPathnameMarker');
	}, 120_000);

	it('G7: the built Worker entry sets no-store on an assets error', async () => {
		const root = await makeKitProject();
		const entry = String((await buildKitProject(root, {})).bundle?.files[0]?.content);
		expect(entry).toMatch(
			/res\.status >= 400\)\s*\{[^}]*["']cache-control["'],\s*["']no-store["']/
		);
	}, 120_000);
});
