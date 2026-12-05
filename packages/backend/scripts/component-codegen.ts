#!/usr/bin/env bun
/**
 * Regenerates `convex-components/<name>/_generated` with the official Convex codegen.
 *
 * Component types need a deployment that accepts a push. The script configures an anonymous
 * local deployment with `convex init`, sets the variables `convex.config.ts` requires to
 * placeholders with `CAPABILITY_PROFILE=test` (the profile that keeps provider groups
 * optional), and runs `convex dev --once`, which pushes and writes the generated files.
 *
 * Every `CONVEX_*` variable is dropped, and the script refuses to run next to an existing
 * `.env`, `.env.local` or `.convex/local`, so no Convex command can select another deployment.
 * It removes the anonymous deployment and its configuration afterwards.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const BACKEND_DIR = path.resolve(import.meta.dirname, '..');
const ENV_LOCAL = path.join(BACKEND_DIR, '.env.local');
const GITIGNORE = path.join(BACKEND_DIR, '.gitignore');
const STATE_DIR = path.join(BACKEND_DIR, '.convex');
const LOCAL_STATE = path.join(STATE_DIR, 'local');
const FOREIGN_SELECTORS = [path.join(BACKEND_DIR, '.env'), ENV_LOCAL, LOCAL_STATE];
const PLACEHOLDER_ENVIRONMENT = [
	'CAPABILITY_PROFILE=test',
	'BETTER_AUTH_SECRET=component-codegen-placeholder-secret',
	'SITE_URL=http://localhost:5173'
].join('\n');

const environment: NodeJS.ProcessEnv = Object.fromEntries(
	Object.entries(process.env).filter(([key]) => !key.startsWith('CONVEX_'))
);
environment.CONVEX_AGENT_MODE = 'anonymous';

function convex(args: readonly string[], input?: string): void {
	const result = spawnSync('bunx', ['convex', ...args], {
		cwd: BACKEND_DIR,
		env: environment,
		input,
		stdio: [input === undefined ? 'inherit' : 'pipe', 'inherit', 'inherit'],
		shell: process.platform === 'win32'
	});
	if (result.status !== 0) {
		throw new Error(`convex ${args.join(' ')} exited with ${result.status ?? result.signal}`);
	}
}

function main(): void {
	const foreign = FOREIGN_SELECTORS.filter((file) => fs.existsSync(file));
	if (foreign.length > 0) {
		throw new Error(
			`${foreign.map((file) => path.relative(process.cwd(), file)).join(', ')} can select another Convex deployment. Run the script in a clean checkout.`
		);
	}
	const gitignore = fs.existsSync(GITIGNORE) ? fs.readFileSync(GITIGNORE, 'utf8') : null;
	const stateDirExisted = fs.existsSync(STATE_DIR);
	process.on('SIGINT', () => {});
	try {
		convex(['init']);
		convex(['env', 'set', '--force'], PLACEHOLDER_ENVIRONMENT);
		convex(['dev', '--once', '--typecheck', 'disable', '--tail-logs', 'disable']);
	} finally {
		fs.rmSync(ENV_LOCAL, { force: true });
		fs.rmSync(stateDirExisted ? LOCAL_STATE : STATE_DIR, { recursive: true, force: true });
		if (gitignore === null) fs.rmSync(GITIGNORE, { force: true });
		else fs.writeFileSync(GITIGNORE, gitignore);
	}
}

try {
	main();
} catch (error: unknown) {
	console.error(error instanceof Error ? error.message : error);
	process.exit(1);
}
