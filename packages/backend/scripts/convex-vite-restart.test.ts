// @vitest-environment node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

type Scenario = 'restart-before-start' | 'restart-after-start';

let tempDir: string;
let eventLog: string;
let originalPath: string | undefined;
let originalUserAgent: string | undefined;

const fakeBackend = [
	'#!/bin/sh',
	'if [ -f live.pid ] && kill -0 "$(cat live.pid)" 2>/dev/null; then',
	'  echo overlap >> "$FAKE_CONVEX_EVENT_LOG"',
	'fi',
	'echo $$ > live.pid',
	'echo "spawn:$2:$$" >> "$FAKE_CONVEX_EVENT_LOG"',
	'exec sleep 30'
].join('\n');

function installFakeExecutables(): string {
	const binDir = path.join(tempDir, 'bin');
	const cacheDir = path.join(tempDir, 'binary-cache');
	fs.mkdirSync(binDir, { recursive: true });
	fs.mkdirSync(cacheDir, { recursive: true });
	const pnpm = path.join(binDir, 'pnpm');
	fs.writeFileSync(pnpm, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
	fs.writeFileSync(path.join(cacheDir, 'convex-local-backend-precompiled-test'), fakeBackend, {
		mode: 0o755
	});
	process.env.PATH = `${binDir}${path.delimiter}${originalPath ?? ''}`;
	process.env.npm_config_user_agent = 'pnpm/10.0.0';
	return cacheDir;
}

function events(): string[] {
	return fs.existsSync(eventLog)
		? fs.readFileSync(eventLog, 'utf-8').trim().split('\n').filter(Boolean)
		: [];
}

async function restart(scenario: Scenario): Promise<string[]> {
	const cacheDir = installFakeExecutables();
	const child = spawn(
		process.execPath,
		[
			'--input-type=module',
			'--eval',
			String.raw`
				import fs from 'node:fs';
				import { EventEmitter } from 'node:events';
				const { FAKE_CONVEX_EVENT_LOG: eventLog, TEST_PROJECT_DIR: projectDir, TEST_CACHE_DIR: cacheDir,
					TEST_SCENARIO: scenario, CONVEX_STARTUP_STATUS_FILE: statusFile } = process.env;
				const record = (line) => fs.appendFileSync(eventLog, line + '\n');
				const events = () => fs.readFileSync(eventLog, 'utf8').trim().split('\n').filter(Boolean);
				const until = async (done) => {
					const deadline = Date.now() + 5000;
					while (!done() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
					if (!done()) throw new Error('Timed out at ' + events().join(','));
				};
				const status = () => {
					const file = projectDir + '/' + statusFile;
					if (!fs.existsSync(file)) return 'none';
					const { outcome, backendUrl } = JSON.parse(fs.readFileSync(file, 'utf8'));
					return outcome + ':' + backendUrl;
				};
				globalThis.fetch = async (input) => {
					if (String(input).endsWith('/version')) return new Response(null, { status: 200 });
					throw new Error('Unexpected local request');
				};
				const { convexLocal } = await import('convex-vite-plugin');
				const start = (port) => {
					const plugin = convexLocal({
						projectDir, convexDir: 'convex', port, siteProxyPort: port + 1,
						instanceName: 'test', instanceSecret: 'instance-secret', adminKey: 'admin-key',
						binaryCacheDir: cacheDir, binaryVersion: 'precompiled-test'
					});
					const httpServer = Object.assign(new EventEmitter(), { address: () => ({ port: 5173 }) });
					plugin.config({}, { command: 'serve', mode: 'development' });
					plugin.configureServer({
						watcher: { add() {}, on() {} }, httpServer, config: { server: { port: 5173 } }, resolvedUrls: null
					});
					return httpServer;
				};
				fs.writeFileSync(eventLog, '');
				const first = start(4310);
				if (scenario === 'restart-after-start') {
					await until(() => status() === 'success:http://localhost:4310');
				} else {
					await new Promise((r) => setTimeout(r, 100));
				}
				start(4320);
				first.emit('close');
				if (scenario === 'restart-before-start') record('status-after-close:' + status());
				await until(() => status() === 'success:http://localhost:4320');
				await new Promise((r) => setTimeout(r, 300));
				process.exit(0);
			`
		],
		{
			cwd: process.cwd(),
			env: {
				...process.env,
				FAKE_CONVEX_EVENT_LOG: eventLog,
				TEST_PROJECT_DIR: tempDir,
				TEST_CACHE_DIR: cacheDir,
				TEST_SCENARIO: scenario,
				CONVEX_STARTUP_STATUS_FILE: 'startup-status.json',
				CONVEX_STARTUP_NONCE: 'nonce',
				CONVEX_STARTUP_MODE: 'dev'
			},
			stdio: ['ignore', 'ignore', 'pipe']
		}
	);
	let stderr = '';
	child.stderr?.setEncoding('utf8');
	child.stderr?.on('data', (chunk: string) => {
		stderr += chunk;
	});
	const exitCode = await new Promise<number | null>((resolve, reject) => {
		child.once('error', reject);
		child.once('exit', resolve);
	});
	expect(exitCode, stderr).toBe(0);
	return events().map((event) => event.replace(/^(spawn:\d+):\d+$/, '$1'));
}

beforeEach(() => {
	tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'convex-vite-restart-'));
	eventLog = path.join(tempDir, 'events.log');
	originalPath = process.env.PATH;
	originalUserAgent = process.env.npm_config_user_agent;
});

afterEach(() => {
	for (const event of events()) {
		const pid = Number(/^spawn:\d+:(\d+)$/.exec(event)?.[1]);
		if (!pid) continue;
		try {
			process.kill(pid, 'SIGKILL');
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
		}
	}
	process.env.PATH = originalPath;
	if (originalUserAgent === undefined) delete process.env.npm_config_user_agent;
	else process.env.npm_config_user_agent = originalUserAgent;
	fs.rmSync(tempDir, { recursive: true, force: true });
});

describe.skipIf(process.platform === 'win32')('convex-vite-plugin Vite restart', () => {
	it('starts only the newest backend when a second restart lands before the first starts', async () => {
		expect(await restart('restart-before-start')).toEqual([
			'status-after-close:none',
			'spawn:4320'
		]);
	});

	it('stops the running backend before the replacement starts', async () => {
		expect(await restart('restart-after-start')).toEqual(['spawn:4310', 'spawn:4320']);
	});
});
