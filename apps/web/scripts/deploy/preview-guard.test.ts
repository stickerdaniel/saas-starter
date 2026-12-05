// @vitest-environment node
import { execFileSync, spawn } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const projectRoot = fileURLToPath(new URL('../..', import.meta.url));
const guardModule = fileURLToPath(new URL('./preview-guard.ts', import.meta.url));
const KEY = 'preview:team:project|secret-token';
const SITE = 'https://feature-x-app.team.workers.dev';

const BUN = execFileSync('sh', ['-c', 'command -v bun'], { encoding: 'utf8' }).trim();

/** The `bunx` of Cloudflare Workers Builds, which splits arguments at whitespace. */
const WORKERS_BUNX = '#!/usr/bin/env bash\nbun x $@\n';

/**
 * A stand-in for `bun x convex env get|set` that keeps the marker in a file.
 * With STUB_HOLD, `env set` hands the write to a grandchild that announces
 * itself and writes only after a delay.
 */
const STUB = `#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
if (process.argv[2] !== 'x') process.exit(9);
const args = process.argv.slice(3);
const marker = path.join(process.env.STUB_STATE, 'marker');
const name = args[args.indexOf('--deployment-name') + 1];
if (args[1] === 'env' && args[2] === 'get') {
	if (fs.existsSync(marker)) process.stdout.write(fs.readFileSync(marker, 'utf8') + '\\n');
	else process.stderr.write('✖ Environment variable "PREVIEW_GENERATION" not found (on preview deployment ' + name + ')\\n');
	process.exit(0);
}
if (args[1] === 'env' && args[2] === 'set') {
	const value = args.at(-1);
	if (process.env.STUB_HOLD) {
		spawnSync('sh', ['-c', 'echo $$ > "$STUB_STATE/grandchild"; sleep 3; printf %s "$1" > "$STUB_STATE/marker"', 'grandchild', value], { stdio: 'ignore' });
	} else {
		fs.writeFileSync(marker, value);
	}
	process.stderr.write('✔ Successfully set PREVIEW_GENERATION (on preview deployment ' + name + ')\\n');
	process.exit(0);
}
process.exit(9);
`;

let root: string;
let origin: string;
let state: string;
let bin: string;

function git(...args: string[]): string {
	return execFileSync(
		'git',
		['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
		{ cwd: origin, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: root } }
	).trim();
}

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), 'preview-guard-'));
	origin = path.join(root, 'origin');
	state = path.join(root, 'state');
	bin = path.join(root, 'bin');
	for (const dir of [origin, state, bin]) mkdirSync(dir);
	writeFileSync(path.join(bin, 'bun'), STUB);
	writeFileSync(path.join(bin, 'bunx'), WORKERS_BUNX);
	chmodSync(path.join(bin, 'bun'), 0o755);
	chmodSync(path.join(bin, 'bunx'), 0o755);
	git('init', '-q', '-b', 'feature/x');
	git('commit', '-q', '--allow-empty', '-m', 'one');
	git('remote', 'add', 'origin', origin);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

interface GuardRun {
	pid: number;
	exited: Promise<{ code: number | null; signal: NodeJS.Signals | null; output: string }>;
}

/** Starts the guard entry in a process group of its own, as the `convex deploy` child runs it. */
function startGuard(
	commit: string,
	options: { hold?: boolean; commandMs?: number } = {}
): GuardRun {
	const child = spawn(
		BUN,
		[
			'-e',
			`const { main } = await import(${JSON.stringify(guardModule)}); process.exitCode = await main({ commandMs: ${options.commandMs ?? 60_000}, headReadMs: 30000 });`
		],
		{
			cwd: projectRoot,
			detached: true,
			stdio: ['ignore', 'pipe', 'pipe'],
			env: {
				PATH: `${bin}${path.delimiter}${process.env.PATH}`,
				HOME: root,
				// `origin` of this repository is the temporary repository itself.
				GIT_DIR: path.join(origin, '.git'),
				WORKERS_CI: '1',
				WORKERS_CI_BRANCH: 'feature/x',
				DEPLOY_PREVIEW_GENERATION: `${commit} ${SITE}`,
				CONVEX_URL: 'https://preview-1.eu-west-1.convex.cloud',
				CONVEX_DEPLOY_KEY: KEY,
				STUB_STATE: state,
				...(options.hold && { STUB_HOLD: '1' })
			}
		}
	);
	let output = '';
	child.stdout.on('data', (chunk) => (output += chunk));
	child.stderr.on('data', (chunk) => (output += chunk));
	return {
		pid: child.pid!,
		exited: new Promise((resolve) =>
			child.on('close', (code, signal) => resolve({ code, signal, output }))
		)
	};
}

function groupAlive(pgid: number): boolean {
	try {
		process.kill(-pgid, 0);
		return true;
	} catch {
		return false;
	}
}

const markerFile = () => path.join(state, 'marker');
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(process.platform === 'win32')('the preview guard entry', () => {
	it('writes the build generation on an unmarked preview', async () => {
		const commit = git('rev-parse', 'HEAD');
		const result = await startGuard(commit).exited;
		expect(result.code).toBe(0);
		expect(readFileSync(markerFile(), 'utf8')).toBe(`${commit} ${SITE}`);
		expect(result.output).not.toContain('secret-token');
	});

	it('refuses once another commit is the branch head', async () => {
		const commit = git('rev-parse', 'HEAD');
		git('commit', '-q', '--allow-empty', '-m', 'two');
		const result = await startGuard(commit).exited;
		expect(result.code).toBe(1);
		expect(result.output).toMatch(/^preview-guard: refused \(/m);
		expect(existsSync(markerFile())).toBe(false);
		expect(result.output).not.toContain('secret-token');
	});

	it('refuses a preview of another generation', async () => {
		const commit = git('rev-parse', 'HEAD');
		writeFileSync(markerFile(), `${'f'.repeat(40)} ${SITE}`);
		const result = await startGuard(commit).exited;
		expect(result.code).toBe(1);
		expect(result.output).toMatch(/^preview-guard: refused \(/m);
		expect(readFileSync(markerFile(), 'utf8')).toBe(`${'f'.repeat(40)} ${SITE}`);
		expect(result.output).not.toContain('secret-token');
	});

	it(
		'ends its whole process group when a command passes its deadline',
		{ timeout: 20_000 },
		async () => {
			const commit = git('rev-parse', 'HEAD');
			const guard = startGuard(commit, { hold: true, commandMs: 1_000 });
			const result = await guard.exited;
			expect(existsSync(path.join(state, 'grandchild'))).toBe(true);
			expect(result.output).not.toMatch(/^preview-guard: refused/m);
			expect(result.code === 0).toBe(false);
			await delay(4_000);
			expect(existsSync(markerFile())).toBe(false);
			expect(groupAlive(guard.pid)).toBe(false);
		}
	);

	it(
		'ends with every process of its group on a signal to the group',
		{ timeout: 20_000 },
		async () => {
			const commit = git('rev-parse', 'HEAD');
			const guard = startGuard(commit, { hold: true });
			while (!existsSync(path.join(state, 'grandchild'))) await delay(20);
			process.kill(-guard.pid, 'SIGTERM');
			const result = await guard.exited;
			expect(result.code === 0).toBe(false);
			await delay(4_000);
			expect(existsSync(markerFile())).toBe(false);
			expect(groupAlive(guard.pid)).toBe(false);
		}
	);
});
