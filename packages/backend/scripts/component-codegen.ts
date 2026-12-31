#!/usr/bin/env bun
/**
 * Regenerates `convex-components/<name>/_generated` with the official Convex codegen.
 *
 * Component types need a deployment that accepts a push. The script configures an anonymous
 * local deployment with `convex init`, sets the variables `convex.config.ts` requires to
 * placeholders with `CAPABILITY_PROFILE=test` (the profile that keeps provider groups
 * optional), and runs `convex dev --once`, which pushes and writes the generated files.
 *
 * Convex commands get only the allowlisted variables below and a temporary home directory,
 * and the script refuses to run next to an existing `.env`, `.env.local` or `.convex/local`,
 * so no Convex command can select or reuse another deployment. It removes the anonymous
 * deployment and its configuration afterwards.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LOCAL_CONVEX_PATIENT_LIMITS } from './local-convex-binary.ts';

const BACKEND_DIR = path.resolve(import.meta.dirname, '..');
const ENV_LOCAL = path.join(BACKEND_DIR, '.env.local');
const GITIGNORE = path.join(BACKEND_DIR, '.gitignore');
const STATE_DIR = path.join(BACKEND_DIR, '.convex');
const LOCAL_STATE = path.join(STATE_DIR, 'local');
const FOREIGN_SELECTORS = [path.join(BACKEND_DIR, '.env'), ENV_LOCAL, LOCAL_STATE];
const INHERITED = new Set([
	'PATH',
	'PATHEXT',
	'SYSTEMROOT',
	'COMSPEC',
	'WINDIR',
	'LANG',
	'TERM',
	'CI'
]);
const PLACEHOLDER_ENVIRONMENT = [
	'CAPABILITY_PROFILE=test',
	'BETTER_AUTH_SECRET=component-codegen-placeholder-secret',
	'SITE_URL=http://localhost:5173'
].join('\n');

function isolatedEnvironment(home: string): NodeJS.ProcessEnv {
	return {
		...Object.fromEntries(
			Object.entries(process.env).filter(([key]) => INHERITED.has(key.toUpperCase()))
		),
		HOME: home,
		USERPROFILE: home,
		TMPDIR: home,
		TEMP: home,
		TMP: home,
		CONVEX_AGENT_MODE: 'anonymous',
		...LOCAL_CONVEX_PATIENT_LIMITS
	};
}

function convex(environment: NodeJS.ProcessEnv, args: readonly string[], input?: string): void {
	const result = spawnSync('bunx', ['convex', ...args], {
		cwd: BACKEND_DIR,
		env: environment,
		input,
		stdio: [input === undefined ? 'ignore' : 'pipe', 'inherit', 'inherit'],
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
	const home = fs.mkdtempSync(path.join(os.tmpdir(), 'component-codegen-'));
	const environment = isolatedEnvironment(home);
	process.on('SIGINT', () => {});
	try {
		convex(environment, ['init']);
		convex(environment, ['env', 'set'], PLACEHOLDER_ENVIRONMENT);
		convex(environment, ['dev', '--once', '--typecheck', 'disable', '--tail-logs', 'disable']);
	} finally {
		fs.rmSync(ENV_LOCAL, { force: true });
		fs.rmSync(stateDirExisted ? LOCAL_STATE : STATE_DIR, { recursive: true, force: true });
		if (gitignore === null) fs.rmSync(GITIGNORE, { force: true });
		else fs.writeFileSync(GITIGNORE, gitignore);
		fs.rmSync(home, { recursive: true, force: true });
	}
}

try {
	main();
} catch (error: unknown) {
	console.error(error instanceof Error ? error.message : error);
	process.exit(1);
}
