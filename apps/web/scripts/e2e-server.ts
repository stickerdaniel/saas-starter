import 'varlock/auto-load';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { redactSensitiveConfig } from 'varlock/env';
import { withCheckoutLock } from '@repo/backend/scripts/checkout-lock.ts';
import {
	clearTestBackendExit,
	recordTestBackendExit,
	testServerLogFile
} from '@repo/backend/scripts/test-backend-exit.ts';

const SHOWN_LINES = 40;
const LAST_OUTPUT_MS = 500;
const LATE_SIGNAL_MS = 2_000;

/**
 * Runs the server of a local Playwright run. Playwright prints its stderr as it comes. Its stdout
 * goes only to a log file, until the server exits on its own: then the last lines follow on
 * stderr, and the run learns of the exit.
 *
 * The server of a second run in the same checkout would stop the backend of the first one and
 * overwrite its log and URL files, so it does not start while another one is running.
 */
export async function runTestServer(
	command: readonly [string, ...string[]],
	cwd = process.cwd()
): Promise<number> {
	const state = path.dirname(testServerLogFile(cwd));
	mkdirSync(state, { recursive: true });
	const taken = new AbortController();
	try {
		return await withCheckoutLock(state, () => superviseServer(command, cwd), {
			onWait: () => taken.abort(),
			signal: taken.signal
		});
	} catch (error) {
		if (error !== taken.signal.reason) throw error;
		console.error(
			'Another E2E run in this checkout has its test server running. ' +
				'Wait until it ends. If that run was killed, stop its server as e2e/README.md describes.'
		);
		return 1;
	}
}

async function superviseServer(
	[file, ...args]: readonly [string, ...string[]],
	cwd: string
): Promise<number> {
	const logFile = testServerLogFile(cwd);
	writeFileSync(logFile, '');
	clearTestBackendExit(cwd);

	// Playwright signals the whole process group, so the server has the signal already.
	const stop = new AbortController();
	for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => stop.abort());

	const lastLines: string[] = [];
	const server = spawn(file, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
	const keep = (line: string): string => {
		const safe: string = redactSensitiveConfig(line);
		appendFileSync(logFile, `${safe}\n`);
		return safe;
	};
	createInterface({ input: server.stdout }).on('line', (line) => {
		lastLines.push(keep(line));
		if (lastLines.length > SHOWN_LINES) lastLines.shift();
	});
	createInterface({ input: server.stderr }).on('line', (line) => console.error(keep(line)));

	const closed = once(server, 'close');
	const { code, signal } = await new Promise<{
		code: number | null;
		signal: NodeJS.Signals | null;
	}>((resolve) => server.once('exit', (code, signal) => resolve({ code, signal })));
	// Bun can take a signal on another thread, so the exit can arrive before the signal that caused it.
	// A running server ends a stop with code 0 or by the signal itself. Any other code is a crash or a
	// stop during the start. It gets one turn of the event loop, which takes most signals that wait
	// beside the exit. A longer wait would hide a crash right before a stop.
	const mayBeStopped = code === 0 || signal === 'SIGINT' || signal === 'SIGTERM';
	const wait = mayBeStopped ? LATE_SIGNAL_MS : 0;
	await sleep(wait, undefined, { signal: stop.signal }).catch(() => undefined);
	const stopped = stop.signal.aborted;
	// A process the server left behind can hold its output open.
	await Promise.race([closed, sleep(LAST_OUTPUT_MS)]);
	if (stopped) return code ?? 0;

	const exit = `The test server exited with ${signal ? `signal ${signal}` : `code ${code}`}`;
	const log = path.relative(cwd, logFile);
	console.error([`${exit}. Full log: ${log}. Its last lines on stdout:`, ...lastLines].join('\n'));
	recordTestBackendExit(new Error(exit), cwd);
	return code || 1;
}

if (import.meta.main) process.exit(await runTestServer([process.execPath, 'run', 'dev:test']));
