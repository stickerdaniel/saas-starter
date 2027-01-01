// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { convexVite, type StartupOutcome } from 'convex-vite';
import type { ViteDevServer } from 'vite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startupReporter } from './local-convex-startup';

const NONCE = 'start-nonce';
const BACKEND_URL = 'http://127.0.0.1:4320';
const VERSION = 'precompiled-2099-01-01-test';

let root: string;

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-convex-startup-'));
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const statusFile = () => path.join(root, '.convex', 'startup-dev.json');
const urlFile = () => path.join(root, '.convex', '.backend-url');
const readStatus = () => JSON.parse(fs.readFileSync(statusFile(), 'utf8'));

function reporter({
	backendUrl = BACKEND_URL,
	file = statusFile(),
	mode = 'dev'
}: { backendUrl?: string; file?: string | null; mode?: string } = {}) {
	fs.mkdirSync(path.join(root, '.convex'), { recursive: true });
	fs.writeFileSync(urlFile(), BACKEND_URL);
	return startupReporter({
		projectDir: root,
		backendUrl,
		urlFile: urlFile(),
		env:
			file === null
				? {}
				: {
						CONVEX_STARTUP_STATUS_FILE: file,
						CONVEX_STARTUP_NONCE: NONCE,
						CONVEX_STARTUP_MODE: mode
					}
	});
}

describe('startupReporter', () => {
	it('publishes the first outcome with the backend URL, nonce and mode', () => {
		const report = reporter();
		report('failure');
		report('success');
		expect(readStatus()).toEqual({
			outcome: 'failure',
			backendUrl: BACKEND_URL,
			nonce: NONCE,
			mode: 'dev'
		});
	});

	it('stays silent for a server whose backend URL a restart replaced', () => {
		reporter({ backendUrl: 'http://127.0.0.1:4330' })('failure');
		expect(fs.existsSync(statusFile())).toBe(false);
	});

	it('writes nothing without a status file', () => {
		reporter({ file: null })('success');
		expect(fs.readdirSync(path.join(root, '.convex'))).toEqual(['.backend-url']);
	});

	it.each([
		['a status file inside src', { file: path.join('src', 'startup.json') }],
		['an unknown mode', { mode: 'preview' }]
	])('refuses %s', (_, options) => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		reporter(options)('success');
		expect(error).toHaveBeenCalledWith(
			expect.stringContaining('[convex] Cannot publish the startup result')
		);
		expect(fs.existsSync(path.join(root, 'src', 'startup.json'))).toBe(false);
		expect(fs.existsSync(statusFile())).toBe(false);
	});
});

const FAKE_BACKEND = `#!/usr/bin/env node
if (process.argv[2] === 'keygen') console.log('admin-key');
else setInterval(() => {}, 1_000);
`;

describe.skipIf(process.platform === 'win32')('startupReporter through convex-vite', () => {
	it('publishes success after the deploy and the seed', async () => {
		const cacheDir = path.join(root, 'cache');
		const binary = path.join(cacheDir, `convex-local-backend-${VERSION}`);
		fs.mkdirSync(cacheDir);
		fs.writeFileSync(binary, FAKE_BACKEND, { mode: 0o755 });
		fs.writeFileSync(`${binary}.sha256`, `sha256:${'0'.repeat(64)}`);
		const convex = path.join(root, 'node_modules', 'convex');
		fs.mkdirSync(path.join(convex, 'bin'), { recursive: true });
		fs.writeFileSync(path.join(root, 'package.json'), '{}');
		fs.writeFileSync(
			path.join(convex, 'package.json'),
			JSON.stringify({ name: 'convex', bin: { convex: 'bin/main.js' } })
		);
		fs.writeFileSync(path.join(convex, 'bin', 'main.js'), 'process.exit(0);\n');
		const backendUrl = 'http://127.0.0.1:0';
		const ready = JSON.stringify({ status: 'success', value: null });
		vi.stubGlobal(
			'fetch',
			async (url: string) =>
				new Response(url === `${backendUrl}/instance_name` ? 'convex-vite' : ready)
		);
		const report = reporter({ backendUrl });
		fs.writeFileSync(urlFile(), backendUrl);
		const outcomes: StartupOutcome[] = [];
		const plugin = convexVite({
			projectDir: root,
			stateDir: '.convex/state',
			port: 0,
			siteProxyPort: 0,
			backend: { version: VERSION, cacheDir },
			watch: false,
			onReady: [{ name: 'localDev:ensureSeededAdmin' }],
			onStartup: (outcome) => {
				outcomes.push(outcome);
				report(outcome);
			},
			log: () => {}
		});
		const server = {
			httpServer: null,
			config: { server: { port: 5173, watch: null } },
			resolvedUrls: null
		} as unknown as ViteDevServer;
		(plugin.configureServer as (server: ViteDevServer) => void)(server);
		await vi.waitFor(() => expect(outcomes).toEqual(['success']), { timeout: 15_000 });
		(plugin.closeServer as () => void)();
		expect(readStatus()).toEqual({ outcome: 'success', backendUrl, nonce: NONCE, mode: 'dev' });
	}, 20_000);
});
