#!/usr/bin/env bun
/**
 * Regenerates `convex-components/<name>/_generated` with the official Convex codegen.
 *
 * Component types need a deployment that accepts a push. The script starts an anonymous
 * local deployment, sets the variables `convex.config.ts` requires to placeholders with
 * `CAPABILITY_PROFILE=test` (the profile that keeps provider groups optional), stops it,
 * and runs `convex dev --once`, which pushes and writes the generated files. It refuses to
 * run when `packages/backend/.env.local` exists, because `convex dev` writes the anonymous
 * deployment there.
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const BACKEND_DIR = path.resolve(import.meta.dirname, '..');
const ENV_LOCAL = path.join(BACKEND_DIR, '.env.local');
const GITIGNORE = path.join(BACKEND_DIR, '.gitignore');
const STARTED = /Developing against deployment/;
const STARTUP_TIMEOUT_MS = 180_000;
const DEV_FLAGS = ['--typecheck', 'disable', '--tail-logs', 'disable'] as const;
const PLACEHOLDER_ENVIRONMENT = {
	CAPABILITY_PROFILE: 'test',
	BETTER_AUTH_SECRET: 'component-codegen-placeholder-secret',
	SITE_URL: 'http://localhost:5173'
} as const;

const environment: NodeJS.ProcessEnv = { ...process.env, CONVEX_AGENT_MODE: 'anonymous' };
for (const key of ['CONVEX_DEPLOYMENT', 'CONVEX_SELF_HOSTED_URL', 'CONVEX_SELF_HOSTED_ADMIN_KEY']) {
	delete environment[key];
}

function convex(args: readonly string[]): void {
	const result = spawnSync('bunx', ['convex', ...args], {
		cwd: BACKEND_DIR,
		env: environment,
		stdio: 'inherit',
		shell: process.platform === 'win32'
	});
	if (result.status !== 0) throw new Error(`convex ${args.join(' ')} exited with ${result.status}`);
}

function startDeployment(): Promise<ChildProcess> {
	const child = spawn('bunx', ['convex', 'dev', ...DEV_FLAGS], {
		cwd: BACKEND_DIR,
		env: environment,
		detached: process.platform !== 'win32',
		shell: process.platform === 'win32',
		stdio: ['ignore', 'pipe', 'pipe']
	});
	return new Promise((resolve, reject) => {
		let output = '';
		const fail = (reason: string) => {
			clearTimeout(timer);
			void stop(child).then(() => reject(new Error(`${reason}\n${output}`)));
		};
		const timer = setTimeout(
			() => fail(`The local deployment did not start within ${STARTUP_TIMEOUT_MS} ms.`),
			STARTUP_TIMEOUT_MS
		);
		const read = (chunk: Buffer) => {
			output += chunk.toString();
			if (STARTED.test(output)) {
				clearTimeout(timer);
				resolve(child);
			}
		};
		child.stdout?.on('data', read);
		child.stderr?.on('data', read);
		child.once('exit', (code) =>
			fail(`convex dev exited with ${code} before the deployment started.`)
		);
	});
}

function stop(child: ChildProcess): Promise<void> {
	if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
		return Promise.resolve();
	}
	const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
	if (process.platform === 'win32') {
		spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
	} else {
		process.kill(-child.pid, 'SIGTERM');
	}
	return exited;
}

async function main(): Promise<void> {
	if (fs.existsSync(ENV_LOCAL)) {
		throw new Error(
			`${path.relative(process.cwd(), ENV_LOCAL)} exists. Move it aside, then run the script again.`
		);
	}
	const gitignore = fs.existsSync(GITIGNORE) ? fs.readFileSync(GITIGNORE, 'utf8') : null;
	try {
		const deployment = await startDeployment();
		try {
			for (const [name, value] of Object.entries(PLACEHOLDER_ENVIRONMENT)) {
				convex(['env', 'set', name, value]);
			}
		} finally {
			await stop(deployment);
		}
		convex(['dev', '--once', ...DEV_FLAGS]);
	} finally {
		fs.rmSync(ENV_LOCAL, { force: true });
		if (gitignore === null) fs.rmSync(GITIGNORE, { force: true });
		else fs.writeFileSync(GITIGNORE, gitignore);
	}
}

main().catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : error);
	process.exit(1);
});
