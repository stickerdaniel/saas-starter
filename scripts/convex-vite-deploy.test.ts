// @vitest-environment node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

type Outcome = {
	imports: string[];
	answeredDuringDeploy: boolean;
	duringDeploy: { page: string; deployRunning: boolean } | null;
	deployEnded: boolean;
	status: { outcome: string } | null;
	elapsedMs: number;
	log: string;
};

const INVOKE_TIMEOUT_MS = 1_000;

let tempDir: string;
let originalPath: string | undefined;
let originalUserAgent: string | undefined;

function installFakeExecutables(deployMs: number): string {
	const binDir = path.join(tempDir, 'bin');
	const cacheDir = path.join(tempDir, 'binary-cache');
	fs.mkdirSync(binDir, { recursive: true });
	fs.mkdirSync(cacheDir, { recursive: true });

	const deployScript = path.join(binDir, 'fake-pnpm.cjs');
	fs.writeFileSync(
		deployScript,
		"const fs = require('node:fs');\n" +
			"fs.appendFileSync(process.env.TEST_EVENT_LOG, 'deploy-start\\n');\n" +
			`setTimeout(() => { fs.appendFileSync(process.env.TEST_EVENT_LOG, 'deploy-end\\n'); }, ${deployMs});\n`
	);
	const pnpm = path.join(binDir, 'pnpm');
	fs.writeFileSync(pnpm, `#!/bin/sh\nexec "${process.execPath}" "${deployScript}" "$@"\n`);
	fs.chmodSync(pnpm, 0o755);

	const backendBinary = path.join(cacheDir, 'convex-local-backend-precompiled-test');
	fs.writeFileSync(backendBinary, '#!/bin/sh\nsleep 15\n');
	fs.chmodSync(backendBinary, 0o755);

	fs.writeFileSync(
		path.join(tempDir, 'entry.js'),
		"import { value } from './dep.js';\nexport const page = value;\n"
	);
	fs.writeFileSync(path.join(tempDir, 'dep.js'), "export const value = 'rendered';\n");
	fs.writeFileSync(path.join(tempDir, 'during.js'), "export const page = 'rendered';\n");

	process.env.PATH = `${binDir}${path.delimiter}${originalPath ?? ''}`;
	process.env.npm_config_user_agent = 'pnpm/10.0.0';
	return cacheDir;
}

async function startDevServer({
	deployMs,
	deployTimeout
}: {
	deployMs: number;
	deployTimeout: number;
}): Promise<Outcome> {
	const cacheDir = installFakeExecutables(deployMs);
	const child = spawn(
		process.execPath,
		[
			'--input-type=module',
			'--eval',
			String.raw`
				import fs from 'node:fs';
				import { readFile } from 'node:fs/promises';
				import path from 'node:path';
				import { createServer, createServerModuleRunnerTransport } from 'vite';
				import { ModuleRunner, ESModulesEvaluator } from 'vite/module-runner';
				const root = process.env.TEST_PROJECT_DIR;
				const eventLog = process.env.TEST_EVENT_LOG;
				const statusFile = process.env.CONVEX_STARTUP_STATUS_FILE;
				const events = () => (fs.existsSync(eventLog) ? fs.readFileSync(eventLog, 'utf8') : '');
				const readStatus = () =>
					fs.existsSync(statusFile) ? JSON.parse(fs.readFileSync(statusFile, 'utf8')) : null;
				globalThis.fetch = async (input) => {
					if (String(input).endsWith('/version')) return new Response(null, { status: 200 });
					throw new Error('Unexpected local request');
				};
				const { convexLocal } = await import('convex-vite-plugin');
				let depRequested;
				const depPending = new Promise((resolve) => {
					depRequested = resolve;
				});
				let runner;
				const imports = [];
				let answeredDuringDeploy = false;
				const load = () =>
					runner.import('/entry.js').then(
						(module) => module.page,
						(error) => String(error.message).slice(0, 120)
					);
				let firstImport;
				let duringDeploy;
				const deployWatch = setInterval(() => {
					if (!runner || !events().includes('deploy-start')) return;
					clearInterval(deployWatch);
					duringDeploy = runner.import('/during.js').then(
						(module) => ({ page: module.page, deployRunning: !events().includes('deploy-end') }),
						(error) => ({ page: String(error.message).slice(0, 120), deployRunning: false })
					);
				}, 20);
				const server = await createServer({
					root,
					configFile: false,
					logLevel: 'silent',
					appType: 'custom',
					server: { middlewareMode: true, hmr: false, watch: null },
					plugins: [
						convexLocal({
							projectDir: root,
							convexDir: 'convex',
							port: 4330,
							siteProxyPort: 4331,
							instanceName: 'test',
							instanceSecret: 'instance-secret',
							adminKey: 'admin-key',
							binaryCacheDir: process.env.TEST_CACHE_DIR,
							deployTimeout: Number(process.env.TEST_DEPLOY_TIMEOUT),
							envVars: async () => {
								firstImport = load().then((result) => {
									answeredDuringDeploy = !events().includes('deploy-end');
									return result;
								});
								await depPending;
								return {};
							}
						}),
						{
							name: 'dep-in-flight',
							load(id) {
								if (this.environment.name !== 'ssr' || !id.endsWith('/dep.js')) return;
								const source = readFile(id, 'utf8');
								depRequested();
								return source;
							}
						}
					]
				});
				runner = new ModuleRunner(
					{
						transport: {
							...createServerModuleRunnerTransport({ channel: server.environments.ssr.hot }),
							timeout: Number(process.env.TEST_INVOKE_TIMEOUT)
						},
						hmr: false,
						sourcemapInterceptor: false
					},
					new ESModulesEvaluator()
				);
				const startedAt = Date.now();
				while (!readStatus() && Date.now() - startedAt < 20000) {
					await new Promise((resolve) => setTimeout(resolve, 25));
				}
				clearInterval(deployWatch);
				if (firstImport) imports.push(await firstImport);
				if (readStatus()?.outcome === 'success') imports.push(await load());
				console.log(
					'OUTCOME ' +
						JSON.stringify({
							imports,
							answeredDuringDeploy,
							duringDeploy: duringDeploy ? await duringDeploy : null,
							deployEnded: events().includes('deploy-end'),
							status: readStatus(),
							elapsedMs: Date.now() - startedAt
						})
				);
				process.exit(0);
			`
		],
		{
			cwd: process.cwd(),
			env: {
				...process.env,
				TEST_PROJECT_DIR: tempDir,
				TEST_CACHE_DIR: cacheDir,
				TEST_EVENT_LOG: path.join(tempDir, 'events.log'),
				TEST_DEPLOY_TIMEOUT: String(deployTimeout),
				TEST_INVOKE_TIMEOUT: String(INVOKE_TIMEOUT_MS),
				CONVEX_STARTUP_STATUS_FILE: path.join(tempDir, '.convex', 'startup-dev-test.json'),
				CONVEX_STARTUP_NONCE: 'start-nonce',
				CONVEX_STARTUP_MODE: 'dev:test'
			},
			stdio: ['ignore', 'pipe', 'pipe']
		}
	);
	let output = '';
	child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
		output += chunk;
	});
	child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
		output += chunk;
	});
	const exitCode = await new Promise<number | null>((resolve, reject) => {
		child.once('error', reject);
		child.once('exit', resolve);
	});
	expect(exitCode, output).toBe(0);
	const line = output.split('\n').find((entry) => entry.startsWith('OUTCOME '));
	expect(line, output).toBeDefined();
	return { ...JSON.parse(line!.slice('OUTCOME '.length)), log: output };
}

beforeEach(() => {
	tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'convex-vite-deploy-'));
	originalPath = process.env.PATH;
	originalUserAgent = process.env.npm_config_user_agent;
});

afterEach(() => {
	process.env.PATH = originalPath;
	if (originalUserAgent === undefined) delete process.env.npm_config_user_agent;
	else process.env.npm_config_user_agent = originalUserAgent;
	fs.rmSync(tempDir, { recursive: true, force: true });
});

describe.skipIf(process.platform === 'win32')('convex-vite-plugin initial deploy', () => {
	it('answers an SSR import that is in flight while a deploy outlasts the invoke timeout', async () => {
		const outcome = await startDevServer({
			deployMs: INVOKE_TIMEOUT_MS * 3,
			deployTimeout: 60_000
		});

		expect(outcome.status?.outcome).toBe('success');
		expect(outcome.imports).toEqual(['rendered', 'rendered']);
		expect(outcome.answeredDuringDeploy).toBe(true);
		expect(outcome.duringDeploy).toEqual({ page: 'rendered', deployRunning: true });
		expect(outcome.deployEnded).toBe(true);
	});

	it('fails the startup with a message that names the deploy when the deploy outlasts its limit', async () => {
		const outcome = await startDevServer({ deployMs: 15_000, deployTimeout: 500 });

		expect(outcome.status?.outcome).toBe('failure');
		expect(outcome.elapsedMs).toBeLessThan(10_000);
		expect(outcome.log).toContain('Deploy failed: Deploy timed out after 500 ms');
	});
});
