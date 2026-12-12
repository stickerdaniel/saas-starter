import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recordTestBackendExit, watchTestBackendExit } from './test-backend-exit';

const tempRoots: string[] = [];

afterEach(() => {
	for (const root of tempRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('test backend exit file', () => {
	it('hands the recorded exit to the watcher once', async () => {
		const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'test-backend-exit-'));
		tempRoots.push(cwd);
		fs.mkdirSync(path.join(cwd, '.convex'));
		const onExit = vi.fn();
		const stop = watchTestBackendExit(onExit, { cwd, intervalMs: 10 });

		recordTestBackendExit(new Error('Convex backend exited unexpectedly with signal SIGSEGV'), cwd);

		await vi.waitFor(() =>
			expect(onExit).toHaveBeenCalledWith('Convex backend exited unexpectedly with signal SIGSEGV')
		);
		await new Promise((resolve) => setTimeout(resolve, 50));
		stop();
		expect(onExit).toHaveBeenCalledTimes(1);
	});
});
