import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	describeTestServerLog,
	recordTestBackendExit,
	testServerLogFile,
	watchTestBackendExit
} from './test-backend-exit';

const tempRoots: string[] = [];

afterEach(() => {
	for (const root of tempRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('test server log', () => {
	it('shows the path and the last lines', () => {
		const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'test-server-log-'));
		tempRoots.push(cwd);
		expect(describeTestServerLog(cwd)).toContain(testServerLogFile(cwd));

		fs.mkdirSync(path.join(cwd, '.convex'));
		const lines = Array.from({ length: 100 }, (_, index) => `line ${index + 1}.`);
		fs.writeFileSync(testServerLogFile(cwd), `${lines.join('\n')}\n`);
		const shown = describeTestServerLog(cwd);

		expect(shown).toContain(testServerLogFile(cwd));
		expect(shown.split('\n').at(-1)).toBe('line 100.');
		expect(shown).not.toContain('line 1.\n');
	});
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
