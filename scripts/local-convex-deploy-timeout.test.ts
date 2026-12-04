import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConvexBackend } from 'convex-vite-plugin/lib';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { LOCAL_CONVEX_READY_TIMEOUT_MS } from './local-convex-binary';
import { parseDeployTimeout } from './local-convex-env';

const SLOW_FIRST_START_MS = 20_000;
const EXIT_REPORT_LIMIT_MS = 5_000;

const parse = (value: string | undefined) =>
	parseDeployTimeout({ LOCAL_CONVEX_DEPLOY_TIMEOUT_MS: value });

describe('parseDeployTimeout', () => {
	it('keeps the plugin default when the variable is unset or empty', () => {
		expect(parse(undefined)).toBeUndefined();
		expect(parse(' ')).toBeUndefined();
	});

	it('returns a positive integer of milliseconds', () => {
		expect(parse('300000')).toBe(300_000);
	});

	it.each(['0', '-1', '1.5', 'Infinity', 'five minutes'])('refuses %s', (value) => {
		expect(() => parse(value)).toThrow(`LOCAL_CONVEX_DEPLOY_TIMEOUT_MS="${value}"`);
	});
});

function backendAnsweringAfter(answerAfterMs: number | undefined) {
	vi.useFakeTimers();
	const start = Date.now();
	vi.stubGlobal('fetch', async (input: string) => {
		if (!input.endsWith('/version')) throw new Error(`Unexpected request to ${input}`);
		if (answerAfterMs === undefined || Date.now() - start < answerAfterMs) {
			throw new TypeError('fetch failed');
		}
		return new Response('unknown', { status: 200 });
	});
	const backend = new ConvexBackend(
		{
			instanceSecret: 'test-secret',
			adminKey: 'test-admin-key',
			healthCheckTimeout: LOCAL_CONVEX_READY_TIMEOUT_MS
		},
		'silent'
	);
	return backend.waitForReady().then(
		() => ({ readyAfterMs: Date.now() - start }),
		(error: Error) => ({ failedAfterMs: Date.now() - start, message: error.message })
	);
}

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('local Convex backend readiness', () => {
	it('accepts a slow first start that answers /version after 20 s', async () => {
		const outcome = backendAnsweringAfter(SLOW_FIRST_START_MS);

		await vi.advanceTimersByTimeAsync(LOCAL_CONVEX_READY_TIMEOUT_MS);

		expect(await outcome).toEqual({ readyAfterMs: expect.any(Number) });
	});

	it('fails a backend that never answers once the limit has passed', async () => {
		const outcome = backendAnsweringAfter(undefined);

		await vi.advanceTimersByTimeAsync(LOCAL_CONVEX_READY_TIMEOUT_MS);

		expect(await outcome).toEqual({
			failedAfterMs: LOCAL_CONVEX_READY_TIMEOUT_MS,
			message: expect.stringContaining('/version to become ready')
		});
	});
});

describe.skipIf(process.platform === 'win32')('local Convex backend exit before ready', () => {
	let root: string | undefined;

	afterEach(() => {
		if (root !== undefined) fs.rmSync(root, { recursive: true, force: true });
	});

	it('fails the start with the exit code at once instead of waiting for the limit', async () => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-convex-ready-'));
		const cacheDir = path.join(root, 'cache');
		fs.mkdirSync(cacheDir);
		fs.writeFileSync(
			path.join(cacheDir, 'convex-local-backend-precompiled-test'),
			"#!/bin/sh\nprintf 'probe: cannot open database\\n' >&2\nexit 3\n",
			{ mode: 0o755 }
		);
		const statusFile = path.join(root, '.convex', 'startup-dev.json');
		const child = spawn(
			process.execPath,
			[
				'--input-type=module',
				'--eval',
				String.raw`
					globalThis.fetch = async () => {
						throw new TypeError('fetch failed');
					};
					const { convexLocal } = await import('convex-vite-plugin');
					convexLocal({
						projectDir: process.env.TEST_PROJECT_DIR,
						convexDir: 'convex',
						port: 4330,
						siteProxyPort: 4331,
						instanceSecret: 'instance-secret',
						adminKey: 'admin-key',
						binaryVersion: 'precompiled-test',
						binaryCacheDir: process.env.TEST_CACHE_DIR,
						healthCheckTimeout: Number(process.env.TEST_READY_TIMEOUT_MS)
					}).configureServer({
						watcher: { add() {}, on() {} },
						httpServer: { address: () => ({ port: 5173 }), once() {} },
						config: { server: { port: 5173 } },
						resolvedUrls: null
					});
				`
			],
			{
				env: {
					...process.env,
					CONVEX_STARTUP_STATUS_FILE: statusFile,
					CONVEX_STARTUP_NONCE: 'start-nonce',
					CONVEX_STARTUP_MODE: 'dev',
					TEST_PROJECT_DIR: root,
					TEST_CACHE_DIR: cacheDir,
					TEST_READY_TIMEOUT_MS: String(LOCAL_CONVEX_READY_TIMEOUT_MS)
				},
				stdio: ['ignore', 'pipe', 'pipe']
			}
		);
		onTestFinished(() => {
			child.kill('SIGKILL');
		});
		let output = '';
		child.stdout.setEncoding('utf8').on('data', (chunk: string) => (output += chunk));
		child.stderr.setEncoding('utf8').on('data', (chunk: string) => (output += chunk));

		await vi.waitFor(() => expect(fs.existsSync(statusFile), output).toBe(true), {
			timeout: EXIT_REPORT_LIMIT_MS,
			interval: 50
		});

		expect(JSON.parse(fs.readFileSync(statusFile, 'utf8'))).toMatchObject({ outcome: 'failure' });
		expect(output).toContain('exited unexpectedly with exit code 3');
		expect(output).toContain('probe: cannot open database');
	});
});
