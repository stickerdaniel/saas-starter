// @vitest-environment node
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testBackendExitFile, testServerLogFile } from '@repo/backend/scripts/test-backend-exit.ts';

const MODULE = path.join(import.meta.dirname, 'e2e-server.ts');
const SCHEMA = path.resolve(import.meta.dirname, '../.env.schema');
const SECRET = 'a-secret-the-server-prints';
const READY = 'the server is ready';

const projects: string[] = [];
afterEach(() => {
	for (const project of projects.splice(0)) rmSync(project, { recursive: true, force: true });
});

/** Starts `server`, a script, the way Playwright starts the test server, after an earlier crash. */
function start(server: string) {
	const cwd = realpathSync(mkdtempSync(path.join(tmpdir(), 'e2e-server-')));
	projects.push(cwd);
	copyFileSync(SCHEMA, path.join(cwd, '.env.schema'));
	writeFileSync(path.join(cwd, 'server.ts'), server);
	mkdirSync(path.join(cwd, '.convex'));
	writeFileSync(testBackendExitFile(cwd), 'the crash of an earlier run');
	return startIn(cwd);
}

function startIn(cwd: string) {
	const { __VARLOCK_ENV: _blob, ...env } = process.env;
	const source = `
		const { runTestServer } = await import(${JSON.stringify(MODULE)});
		process.exit(await runTestServer(['bun', 'server.ts']));`;
	const child = spawn('bun', ['-e', source], {
		cwd,
		env: { ...env, VARLOCK_ENV: 'test', AUTH_E2E_TEST_SECRET: SECRET },
		detached: true,
		stdio: ['ignore', 'pipe', 'pipe']
	});
	const ended = Promise.all([once(child, 'exit'), text(child.stdout), text(child.stderr)]).then(
		([[code], stdout, stderr]) => ({ code, stdout, stderr })
	);
	/** Signals the process group as Playwright does. */
	const interrupt = () => process.kill(-child.pid!, 'SIGINT');
	return {
		cwd,
		ended,
		interrupt,
		stop: () => process.kill(-child.pid!, 'SIGKILL'),
		log: () => readFileSync(testServerLogFile(cwd), 'utf8'),
		recorded: () =>
			existsSync(testBackendExitFile(cwd))
				? readFileSync(testBackendExitFile(cwd), 'utf8')
				: undefined,
		/** Interrupts while the starter gets no CPU time. */
		stopWhileStalled: async () => {
			child.kill('SIGSTOP');
			interrupt();
			await vi.waitFor(() => expect(existsSync(path.join(cwd, 'stopped'))).toBe(true), {
				timeout: 30_000
			});
			await sleep(100);
			child.kill('SIGCONT');
		}
	};
}

describe('runTestServer', { timeout: 60_000 }, () => {
	it('shows why the server exited and reports the exit to the run', async () => {
		const server = start(`
			for (let line = 1; line <= 100; line++) console.log('line ' + line + '.');
			console.log('secret ' + process.env.AUTH_E2E_TEST_SECRET);
			console.log('the port is taken');
			process.exit(3);`);
		const { code, stdout, stderr } = await server.ended;

		expect(code).toBe(3);
		expect(stdout).toBe('');
		expect(stderr).toContain('the port is taken');
		expect(stderr).toContain('line 100.');
		expect(stderr).not.toContain('line 1.');
		expect(server.recorded()).toBe('The test server exited with code 3');
		expect(server.log()).toContain('line 1.');
		expect(stderr + server.log()).not.toContain(SECRET);
	});

	it('reports a server that exits without an error', async () => {
		const server = start(`console.log('done early');`);
		const { code, stderr } = await server.ended;

		expect(code).not.toBe(0);
		expect(stderr).toContain('done early');
		expect(server.recorded()).toBe('The test server exited with code 0');
	});

	it('leaves the server of a run that is still going alone', async () => {
		const first = start(`
			setInterval(() => {}, 1_000);
			console.log(${JSON.stringify(READY)});`);
		await vi.waitFor(() => expect(first.log()).toContain(READY), { timeout: 30_000 });
		try {
			writeFileSync(path.join(first.cwd, 'server.ts'), 'process.exit(3);');
			const { code, stderr } = await startIn(first.cwd).ended;

			expect(code).toBe(1);
			expect(stderr).toContain('Another E2E run in this checkout has its test server running');
			expect(first.log()).toContain(READY);
			expect(first.recorded()).toBeUndefined();
		} finally {
			first.stop();
			await first.ended;
		}
	});

	it.skipIf(process.platform === 'win32')(
		'stays silent when Playwright stops the server while the starter is stalled',
		async () => {
			const server = start(`
			process.on('SIGINT', () => {
				require('node:fs').writeFileSync('stopped', '');
				process.exit(0);
			});
			setInterval(() => {}, 1_000);
			console.log(${JSON.stringify(READY)});`);
			await vi.waitFor(() => expect(server.log()).toContain(READY), { timeout: 30_000 });
			await server.stopWhileStalled();
			const { code, stdout, stderr } = await server.ended;

			expect(code).toBe(0);
			expect(stdout + stderr).toBe('');
			expect(server.recorded()).toBeUndefined();
		}
	);

	it.skipIf(process.platform === 'win32')(
		'stays silent when Playwright stops a starting server and it exits with code 1',
		async () => {
			const server = start(`
			process.on('SIGINT', () => setTimeout(() => process.exit(1), 1_000));
			setInterval(() => {}, 1_000);
			console.log(${JSON.stringify(READY)});`);
			await vi.waitFor(() => expect(server.log()).toContain(READY), { timeout: 30_000 });
			server.interrupt();
			const { code, stdout, stderr } = await server.ended;

			expect(code).toBe(1);
			expect(stdout + stderr).toBe('');
			expect(server.recorded()).toBeUndefined();
		}
	);

	/** Exits with `code`, and the starter gets its signal later. */
	const exitBeforeSignal = (code: number, seconds = 1, stdio = 'ignore') => `
		const signalLater = ['-c', 'sleep ${seconds}; kill -INT "$0"; sleep 1', String(process.ppid)];
		require('node:child_process').spawn('sh', signalLater, { detached: true, stdio: '${stdio}' });
		process.exit(${code});`;

	it.skipIf(process.platform === 'win32')(
		'stays silent when the signal arrives after the exit it caused',
		async () => {
			const server = start(exitBeforeSignal(0));
			const { code, stdout, stderr } = await server.ended;

			expect(code).toBe(0);
			expect(stdout + stderr).toBe('');
			expect(server.recorded()).toBeUndefined();
		}
	);

	it.skipIf(process.platform === 'win32')(
		'reports a crash right before Playwright stops the server',
		async () => {
			const server = start(exitBeforeSignal(3));
			const { code, stderr } = await server.ended;

			expect(code).toBe(3);
			expect(stderr).toContain('The test server exited with code 3');
			expect(server.recorded()).toBe('The test server exited with code 3');
		}
	);

	it.skipIf(process.platform === 'win32')(
		'reports a crash when the stop arrives while a left process holds the output open',
		async () => {
			const server = start(exitBeforeSignal(3, 0.2, 'inherit'));
			const { code } = await server.ended;

			expect(code).toBe(3);
			expect(server.recorded()).toBe('The test server exited with code 3');
		}
	);
});
