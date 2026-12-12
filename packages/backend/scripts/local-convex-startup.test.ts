// @vitest-environment node
import fs from 'node:fs';
import { createServer } from 'node:net';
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
const http = require('node:http');
const args = process.argv.slice(2);
const option = (name) => args[args.indexOf(name) + 1];
if (args[0] === 'keygen') {
	console.log('key-' + option('--instance-secret'));
	process.exit(0);
}
const adminKey = 'Convex key-' + option('--instance-secret');
http
	.createServer((req, res) => {
		req.resume();
		req.on('end', () => {
			if (req.url === '/instance_name') return res.end(option('--instance-name'));
			if (req.url === '/api/query' && req.headers.authorization !== adminKey) {
				res.statusCode = 401;
				return res.end('{}');
			}
			res.end(JSON.stringify({ status: 'success', value: null }));
		});
	})
	.listen(Number(option('--port')), '127.0.0.1');
http.createServer((_req, res) => res.end('site')).listen(Number(option('--site-proxy-port')), '127.0.0.1');
`;

async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as { port: number };
	await new Promise((resolve) => server.close(resolve));
	return port;
}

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
		const port = await freePort();
		const backendUrl = `http://127.0.0.1:${port}`;
		const report = reporter({ backendUrl });
		fs.writeFileSync(urlFile(), backendUrl);
		const outcomes: StartupOutcome[] = [];
		const plugin = convexVite({
			projectDir: root,
			stateDir: '.convex/state',
			port,
			siteProxyPort: await freePort(),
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
