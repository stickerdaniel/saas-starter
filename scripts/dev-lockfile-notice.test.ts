import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
	chmodSync,
	cpSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { usePrivateCheckout } from '../packages/tooling/src/private-checkout';
import { testExecutable } from '../packages/tooling/src/test-executable';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const READY_MS = 180_000;
const NOTICE_MS = 30_000;
const STOP_MS = 20_000;
const CASE_MS = READY_MS + 4 * NOTICE_MS + STOP_MS;
const LOCKFILE_NOTICE = '[confect-dev] ../../bun.lock changed. Restart the dev server to apply it.';
const LOCAL_READY = /^\[confect-dev\] Backend ready at \S+\. Watching for changes\.$/;
const CLOUD_READY = /^\[confect-dev\] Watching for changes\.$/;
const STAND_IN_LINE = '[stand-in] ';
const INSTALLED = ['packages/emails/src/generated'];
const INHERITED = ['CI', 'PORTLESS_SITE_URL', 'E2E_OVERRIDE_SITE_URL', 'DEV_RESTART_FILES'];
const RUNS = {
	dev: ['run', 'dev'],
	'dev:test': ['run', '--cwd', 'apps/web', 'dev:test'],
	'dev:backend:cloud': ['run', '--cwd', 'apps/web', 'dev:backend:cloud'],
	'dev:cloud': ['run', '--cwd', 'apps/web', 'dev:cloud']
} as const satisfies Record<string, readonly string[]>;
const WORKSPACE_PREFIX = /^@repo\/web [\w:]+: /;

type Script = keyof typeof RUNS;

const checkout = usePrivateCheckout('dev-lockfile-notice-', ROOT);

const viteStandIn = `import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { computeLocalConvexStateId } from ${JSON.stringify(path.join('..', '..', '..', '..', 'packages', 'backend', 'scripts', 'local-convex-env.ts'))};
writeFileSync(path.join('.stand-in', String(process.pid)), '');
console.log('${STAND_IN_LINE}' + JSON.stringify({
	command: 'vite',
	lifecycle: process.env.npm_lifecycle_event,
	restartFiles: process.env.DEV_RESTART_FILES ?? null,
	cwd: process.cwd()
}));
const mode = process.env.CONVEX_STARTUP_MODE;
if (mode === 'dev' || mode === 'dev:test') {
	const backendUrl = 'http://127.0.0.1:9';
	const state = path.join('.convex', computeLocalConvexStateId(process.cwd(), mode === 'dev:test' ? 'e2e' : undefined));
	mkdirSync(state, { recursive: true });
	writeFileSync(path.join(state, 'keys.json'), JSON.stringify({ adminKey: 'stand-in-admin-key' }));
	writeFileSync(path.join('.convex', mode === 'dev:test' ? '.test-backend-url' : '.backend-url'), backendUrl);
	writeFileSync(process.env.CONVEX_STARTUP_STATUS_FILE, JSON.stringify({
		outcome: 'success',
		backendUrl,
		nonce: process.env.CONVEX_STARTUP_NONCE,
		mode
	}));
}
const stop = () => process.exit(0);
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 1_000);
`;

const convexEnvironment = [
	'BETTER_AUTH_SECRET=stand-in-secret',
	'SITE_URL=https://example.com',
	'CAPABILITY_PROFILE=preview',
	'RESEND_API_KEY=re_stand_in',
	'AUTH_EMAIL=noreply@example.com',
	'EMAIL_ASSET_URL=https://example.com',
	'AUTUMN_SECRET_KEY=am_sk_stand_in',
	'OPENROUTER_API_KEY=sk-or-stand-in'
];

const convexStandIn = `const [command, action] = process.argv.slice(2);
console.log('${STAND_IN_LINE}' + JSON.stringify({ command: 'convex', args: process.argv.slice(2), cwd: process.cwd() }));
if (command === 'env' && action === 'set') process.exit(0);
if (command === 'env' && action === 'list') {
	console.log(${JSON.stringify(convexEnvironment.join('\n'))});
	process.exit(0);
}
if (command === 'dev') process.exit(0);
process.exit(1);
`;

function prepareFixture(repository: string): void {
	for (const directory of INSTALLED) {
		cpSync(path.join(ROOT, directory), path.join(repository, directory), { recursive: true });
	}
	const bin = path.join(repository, 'apps', 'web', 'node_modules', '.bin');
	rmSync(bin, { recursive: true, force: true });
	mkdirSync(bin);
	const bun = testExecutable('bun');
	for (const [name, source] of [
		['vite', viteStandIn],
		['convex', convexStandIn]
	] as const) {
		const script = path.join(bin, `${name}.stand-in.ts`);
		writeFileSync(script, source);
		writeFileSync(
			path.join(bin, name),
			`#!/bin/sh\nexec ${JSON.stringify(bun)} ${JSON.stringify(script)} "$@"\n`
		);
		chmodSync(path.join(bin, name), 0o755);
	}
	mkdirSync(path.join(repository, 'apps', 'web', '.stand-in'));
}

function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => {
			const address = server.address();
			server.close(() =>
				typeof address === 'object' && address !== null
					? resolve(address.port)
					: reject(new Error('no port'))
			);
		});
	});
}

async function fixtureEnv(): Promise<NodeJS.ProcessEnv> {
	const env: NodeJS.ProcessEnv = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (key.startsWith('npm_') || key.startsWith('VITEST') || key === 'NODE_ENV') continue;
		if (INHERITED.includes(key)) continue;
		env[key] = value;
	}
	env.PATH = (process.env.PATH ?? '')
		.split(path.delimiter)
		.filter((entry) => !entry.split(path.sep).includes('node_modules'))
		.join(path.delimiter);
	env.DEV_VITE_PORT = String(await freePort());
	env.TEST_VITE_PORT = String(await freePort());
	return env;
}

type Command = {
	child: ChildProcess;
	lines: string[];
	exited: Promise<void>;
	waitFor: (match: (line: string) => boolean, ms: number, fault: string) => Promise<void>;
};

const started: Command[] = [];

const outputLine = (line: string) => line.replace(WORKSPACE_PREFIX, '').trimEnd();

function startCommand(script: Script, env: NodeJS.ProcessEnv): Command {
	const child = spawn(testExecutable('bun'), RUNS[script], {
		cwd: checkout().repository,
		env,
		detached: true,
		stdio: ['ignore', 'pipe', 'pipe']
	});
	const lines: string[] = [];
	const listeners = new Set<() => void>();
	let ended = false;
	const exited = new Promise<void>((resolve) =>
		child.once('exit', () => {
			ended = true;
			for (const listener of listeners) listener();
			resolve();
		})
	);
	for (const stream of [child.stdout, child.stderr]) {
		let rest = '';
		stream?.setEncoding('utf8');
		stream?.on('data', (chunk: string) => {
			const parts = (rest + chunk).split('\n');
			rest = parts.pop() ?? '';
			lines.push(...parts.map(outputLine));
			for (const listener of listeners) listener();
		});
	}
	const waitFor = (match: (line: string) => boolean, ms: number, fault: string) =>
		new Promise<void>((resolve, reject) => {
			const fail = (reason: string) => {
				listeners.delete(check);
				clearTimeout(deadline);
				reject(new Error(`${fault} (${reason}). Output:\n${lines.join('\n')}`));
			};
			const check = () => {
				if (lines.some(match)) {
					listeners.delete(check);
					clearTimeout(deadline);
					resolve();
				} else if (ended) fail('the command exited');
			};
			const deadline = setTimeout(() => fail(`no line within ${ms} ms`), ms);
			listeners.add(check);
			check();
		});
	const command = { child, lines, exited, waitFor };
	started.push(command);
	return command;
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
	try {
		process.kill(-pid, signal);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
	}
}

async function stop(command: Command): Promise<void> {
	const pid = command.child.pid;
	if (pid === undefined || command.child.exitCode !== null || command.child.signalCode !== null) {
		return;
	}
	signalGroup(pid, 'SIGTERM');
	const stopped = await Promise.race([
		command.exited.then(() => true),
		new Promise<false>((resolve) => setTimeout(() => resolve(false), STOP_MS))
	]);
	if (!stopped) {
		signalGroup(pid, 'SIGKILL');
		await command.exited;
	}
}

function standInPids(): number[] {
	const directory = path.join(checkout().repository, 'apps', 'web', '.stand-in');
	return readdirSync(directory).map(Number);
}

async function waitUntilGone(pids: number[]): Promise<number[]> {
	const deadline = Date.now() + STOP_MS;
	while (pids.some(alive) && Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	return pids.filter(alive);
}

const touched = new Map<string, Buffer>();

function rewrite(file: string, contents: Buffer | string): void {
	const absolute = path.join(checkout().repository, file);
	if (!touched.has(absolute)) touched.set(absolute, readFileSync(absolute));
	const temporary = path.join(
		path.dirname(absolute),
		`${path.extname(absolute)}-${randomBytes(8).toString('hex')}.tmp`
	);
	writeFileSync(temporary, contents, { flag: 'wx' });
	renameSync(temporary, absolute);
}

function original(file: string): Buffer {
	const absolute = path.join(checkout().repository, file);
	return touched.get(absolute) ?? readFileSync(absolute);
}

function remove(file: string): void {
	const absolute = path.join(checkout().repository, file);
	if (!touched.has(absolute)) touched.set(absolute, readFileSync(absolute));
	rmSync(absolute);
}

const linked = new Map<string, string>();

function linkToCopy(file: string): void {
	const absolute = path.join(checkout().repository, file);
	if (!touched.has(absolute)) touched.set(absolute, readFileSync(absolute));
	const target = `${absolute}.target`;
	linked.set(absolute, target);
	renameSync(absolute, target);
	symlinkSync(target, absolute);
}

beforeAll(() => {
	prepareFixture(checkout().repository);
});

afterEach(async () => {
	const commands = started.splice(0);
	for (const command of commands) await stop(command);
	const directory = path.join(checkout().repository, 'apps', 'web', '.stand-in');
	const left = await waitUntilGone(standInPids());
	for (const pid of left) process.kill(pid, 'SIGKILL');
	for (const entry of readdirSync(directory)) rmSync(path.join(directory, entry));
	for (const [link, target] of linked) {
		rmSync(link, { force: true });
		rmSync(target, { force: true });
	}
	linked.clear();
	for (const [file, contents] of touched) writeFileSync(file, contents);
	touched.clear();
	expect(left).toEqual([]);
	expect(commands.filter(({ child }) => child.pid !== undefined && alive(child.pid))).toEqual([]);
});

function standIns(lines: readonly string[]) {
	return lines
		.filter((line) => line.startsWith(STAND_IN_LINE))
		.map(
			(line) =>
				JSON.parse(line.slice(STAND_IN_LINE.length)) as {
					command: string;
					lifecycle?: string;
					restartFiles?: string | null;
					cwd?: string;
				}
		);
}

const noticeOf = (file: string) => (line: string) =>
	line === `[confect-dev] ${file} changed. Restart the dev server to apply it.`;

async function startReady(script: Script, ready: RegExp): Promise<Command> {
	const command = startCommand(script, await fixtureEnv());
	await command.waitFor(
		(line) => ready.test(line),
		READY_MS,
		`Fixture fault: ${script} never printed the runner's readiness line`
	);
	rewrite(
		'packages/backend/package.json',
		Buffer.concat([original('packages/backend/package.json'), Buffer.from('\n')])
	);
	await command.waitFor(
		noticeOf('package.json'),
		NOTICE_MS,
		`${script} gave no package.json notice`
	);
	return command;
}

async function expectOneLockfileNotice(script: Script, ready: RegExp): Promise<Command> {
	const command = await startReady(script, ready);
	const notices = () => command.lines.filter((line) => line === LOCKFILE_NOTICE).length;
	const lockfile = original('bun.lock');

	rewrite('bun.lock', lockfile);
	rewrite(
		'packages/backend/convex.json',
		Buffer.concat([original('packages/backend/convex.json'), Buffer.from('\n')])
	);
	await command.waitFor(noticeOf('convex.json'), NOTICE_MS, `${script} gave no convex.json notice`);
	expect(notices(), 'a rewrite with the same bytes').toBe(0);

	rewrite('bun.lock', Buffer.concat([lockfile, Buffer.from('\n')]));
	await command.waitFor(
		(line) => line === LOCKFILE_NOTICE,
		NOTICE_MS,
		`${script} gave no bun.lock notice`
	);
	rewrite('bun.lock', Buffer.concat([lockfile, Buffer.from('\n\n')]));
	rewrite(
		'apps/web/vite.config.ts',
		Buffer.concat([original('apps/web/vite.config.ts'), Buffer.from('\n')])
	);
	await command.waitFor(
		noticeOf('../../apps/web/vite.config.ts'),
		NOTICE_MS,
		`${script} gave no vite.config.ts notice`
	);
	expect(notices(), 'two changes of the bytes').toBe(1);
	return command;
}

describe.skipIf(process.platform === 'win32')('the lockfile notice of the dev commands', () => {
	it('reads an output line with and without the prefix of a workspace command alike', () => {
		const record = `${STAND_IN_LINE}{"command":"vite"}`;
		expect([`@repo/web dev:test: ${record}  `, `${record}  `].map(outputLine)).toEqual([
			record,
			record
		]);
	});

	it(
		'dev gives one notice',
		async () => {
			const command = await expectOneLockfileNotice('dev', LOCAL_READY);
			expect(standIns(command.lines)).toContainEqual(
				expect.objectContaining({
					command: 'vite',
					lifecycle: 'dev',
					restartFiles: '../../bun.lock',
					cwd: path.join(checkout().repository, 'apps/web')
				})
			);
		},
		CASE_MS
	);

	it(
		'dev:test gives one notice',
		async () => {
			const command = await expectOneLockfileNotice('dev:test', LOCAL_READY);
			expect(standIns(command.lines)).toContainEqual(
				expect.objectContaining({
					command: 'vite',
					lifecycle: 'dev:test',
					restartFiles: '../../bun.lock',
					cwd: path.join(checkout().repository, 'apps/web')
				})
			);
		},
		CASE_MS
	);

	it(
		'dev:backend:cloud gives one notice',
		async () => {
			const command = await expectOneLockfileNotice('dev:backend:cloud', CLOUD_READY);
			expect(standIns(command.lines)).toContainEqual(
				expect.objectContaining({
					command: 'convex',
					cwd: path.join(checkout().repository, 'apps/web')
				})
			);
		},
		CASE_MS
	);

	it(
		'dev starts without bun.lock and gives one notice when the file appears',
		async () => {
			const lockfile = original('bun.lock');
			remove('bun.lock');
			const command = await startReady('dev', LOCAL_READY);
			rewrite('bun.lock', lockfile);
			await command.waitFor(
				(line) => line === LOCKFILE_NOTICE,
				NOTICE_MS,
				'dev gave no notice for the new bun.lock'
			);
			rewrite('bun.lock', Buffer.concat([lockfile, Buffer.from('\n')]));
			rewrite(
				'apps/web/vite.config.ts',
				Buffer.concat([original('apps/web/vite.config.ts'), Buffer.from('\n')])
			);
			await command.waitFor(
				noticeOf('../../apps/web/vite.config.ts'),
				NOTICE_MS,
				'dev gave no vite.config.ts notice'
			);
			expect(command.lines.filter((line) => line === LOCKFILE_NOTICE)).toHaveLength(1);
		},
		CASE_MS
	);

	it(
		'dev gives a notice when a save replaces a symlinked bun.lock',
		async () => {
			const lockfile = original('bun.lock');
			linkToCopy('bun.lock');
			const command = await startReady('dev', LOCAL_READY);
			rewrite('bun.lock', Buffer.concat([lockfile, Buffer.from('\n')]));
			await command.waitFor(
				(line) => line === LOCKFILE_NOTICE,
				NOTICE_MS,
				'dev gave no notice for the bun.lock that replaced the link'
			);
		},
		CASE_MS
	);

	it(
		'dev:cloud gives one notice and starts the frontend child with the variable',
		async () => {
			const command = await expectOneLockfileNotice('dev:cloud', CLOUD_READY);
			await command.waitFor(
				(line) => standIns([line]).some(({ command }) => command === 'vite'),
				READY_MS,
				'Fixture fault: the frontend stand-in of dev:cloud never printed its record'
			);
			expect(standIns(command.lines)).toContainEqual(
				expect.objectContaining({
					command: 'vite',
					lifecycle: 'dev:frontend',
					restartFiles: '../../bun.lock',
					cwd: path.join(checkout().repository, 'apps/web')
				})
			);
		},
		CASE_MS + READY_MS
	);
});
