import fs from 'node:fs';
import path from 'node:path';

const POLL_INTERVAL_MS = 2_000;
const SHOWN_LINES = 40;

/**
 * Says that the test server or its Convex backend exited on its own. Playwright
 * stops watching a webServer once it answered, so this file is the only report
 * of a later crash. Every start of the server clears it.
 */
export function testBackendExitFile(cwd = process.cwd()): string {
	return path.join(cwd, '.convex', '.test-backend-exit');
}

export function testServerLogFile(cwd = process.cwd()): string {
	return path.join(cwd, '.convex', '.test-server.log');
}

/** Names the log and quotes its end. The log holds no secrets, because e2e-server.ts redacts them. */
export function describeTestServerLog(cwd = process.cwd()): string {
	const file = testServerLogFile(cwd);
	const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trimEnd().split('\n') : [];
	return [`Server log: ${file}. Its last lines:`, ...lines.slice(-SHOWN_LINES)].join('\n');
}

export function clearTestBackendExit(cwd = process.cwd()): void {
	fs.rmSync(testBackendExitFile(cwd), { force: true });
}

export function recordTestBackendExit(error: Error, cwd = process.cwd()): void {
	fs.writeFileSync(testBackendExitFile(cwd), error.message);
}

function readTestBackendExit(cwd: string): string | undefined {
	try {
		return fs.readFileSync(testBackendExitFile(cwd), 'utf8');
	} catch {
		return undefined;
	}
}

export function watchTestBackendExit(
	onExit: (error: string) => void,
	{ cwd = process.cwd(), intervalMs = POLL_INTERVAL_MS } = {}
): () => void {
	const timer = setInterval(() => {
		const error = readTestBackendExit(cwd);
		if (error === undefined) return;
		clearInterval(timer);
		onExit(error);
	}, intervalMs);
	timer.unref();
	return () => clearInterval(timer);
}
