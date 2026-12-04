import type * as FsModule from 'node:fs';
import { mkdtempSync, rmSync, writeFileSync, type PathLike } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { watchCheckoutForRuns } from './confect-dev';

vi.mock('node:fs', async (importOriginal) => {
	const actual = await importOriginal<typeof FsModule>();
	return { ...actual, watch: (target: PathLike) => actual.watch(target) };
});

const roots: string[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it('names a restart file a developer changes once while the system delivers no file event', async () => {
	const root = mkdtempSync(path.join(tmpdir(), 'confect-dev-lost-events-'));
	roots.push(root);
	const config = path.join(root, 'launcher.config.ts');
	writeFileSync(path.join(root, 'package.json'), '{}');
	writeFileSync(config, 'export default {};\n');
	const logs: string[] = [];
	const watcher = watchCheckoutForRuns({
		root,
		restartFiles: [config],
		request: () => {},
		log: (line) => logs.push(line)
	});
	try {
		writeFileSync(config, 'export default { changed: true };\n');
		await vi.waitFor(
			() =>
				expect(logs).toEqual(['launcher.config.ts changed. Restart the dev server to apply it.']),
			{ timeout: 10_000 }
		);
	} finally {
		watcher.close();
	}
});
