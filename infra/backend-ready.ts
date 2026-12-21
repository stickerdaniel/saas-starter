import { spawnSync } from 'node:child_process';
import { dockerHost } from './infra-revision.ts';
import { required } from './inputs.ts';

export const MIGRATED = 'db metadata version up to date';

const DOCKER_MS = 20_000;
const FETCH_MS = 5_000;

interface Exit {
	readonly status: number | undefined;
	readonly output: string;
}

interface LogRead {
	readonly streams: ReadonlyArray<ReadableStream<Uint8Array>>;
	readonly exited: Promise<number | undefined>;
	readonly kill: () => void;
}

export interface ReadyDeps {
	readonly docker: (args: readonly string[], timeoutMs: number) => Exit;
	readonly logs: (args: readonly string[], timeoutMs: number) => LogRead;
	readonly reachable: (url: string, timeoutMs: number) => Promise<boolean>;
	readonly sleep: (ms: number) => Promise<void>;
	readonly now: () => number;
}

export interface ReadyTarget {
	readonly container: string;
	readonly url: string;
}

interface Readiness {
	readonly ready: boolean;
	readonly message: string;
}

export const stampPath = (startedAt: string) =>
	`/tmp/backend-ready-${startedAt.replace(/\D/g, '')}`;

export const rotatedMessage = (container: string, startedAt: string) =>
	`${container} logged no "${MIGRATED}" since its start at ${startedAt}. No deploy has verified this start, and a rotated log no longer holds the line: restart ${container} once and deploy again.`;

async function contains(stream: ReadableStream<Uint8Array>) {
	const decoder = new TextDecoder();
	let tail = '';
	for await (const chunk of stream) {
		const text = tail + decoder.decode(chunk, { stream: true });
		if (text.includes(MIGRATED)) return true;
		tail = text.slice(1 - MIGRATED.length);
	}
	return false;
}

async function readLogs(read: LogRead) {
	const found = await Promise.all(
		read.streams.map(async (stream) => {
			const hit = await contains(stream).catch(() => false);
			if (hit) read.kill();
			return hit;
		})
	);
	if (found.includes(true)) return 'found';
	return (await read.exited) === 0 ? 'missing' : 'failed';
}

export async function waitForBackend(
	target: ReadyTarget,
	deps: ReadyDeps,
	deadlineMs = 180_000,
	intervalMs = 1_000
): Promise<Readiness> {
	const { container } = target;
	const version = `${new URL('/version', target.url)}`;
	const deadline = deps.now() + deadlineMs;
	const left = () => deadline - deps.now();
	const budget = (cap: number) => Math.min(cap, Math.floor(left()));
	let skipped = false;
	const run = (cap: number) => {
		const timeoutMs = budget(cap);
		skipped ||= timeoutMs <= 0;
		return timeoutMs > 0 ? timeoutMs : undefined;
	};
	const docker = (...args: string[]): Exit => {
		const timeoutMs = run(DOCKER_MS);
		return timeoutMs ? deps.docker(args, timeoutMs) : { status: undefined, output: '' };
	};
	const logs = async (start: string) => {
		const timeoutMs = run(DOCKER_MS);
		return timeoutMs
			? readLogs(deps.logs(['logs', '--since', start, container], timeoutMs))
			: 'failed';
	};
	const reachable = async () => {
		const timeoutMs = run(FETCH_MS);
		return timeoutMs !== undefined && deps.reachable(version, timeoutMs);
	};
	const pause = () => deps.sleep(Math.max(0, Math.min(intervalMs, left())));
	const startedAt = () => {
		const result = docker('inspect', '--format', '{{.State.StartedAt}}', container);
		return result.status === 0 ? result.output.trim() : undefined;
	};
	const logsFailed = `docker logs ${container} failed`;
	let rotated: string | undefined;
	let failure = `${container} never answered /version`;
	const fail = (message: string) => {
		if (!skipped) failure = message;
	};
	while (left() > 0) {
		if (docker('exec', container, 'curl', '-sf', 'http://localhost:3210/version').status !== 0) {
			fail(`${container} never answered /version`);
			await pause();
			continue;
		}
		const start = startedAt();
		if (!start) {
			fail(`docker inspect ${container} failed`);
			await pause();
			continue;
		}
		if (rotated !== start) rotated = undefined;
		const stamp = stampPath(start);
		const tested = docker('exec', container, 'test', '-e', stamp).status;
		if (tested === 1) {
			const read = await logs(start);
			if (read !== 'failed') rotated = read === 'missing' ? start : undefined;
			if (read !== 'found') {
				fail(logsFailed);
				await pause();
				continue;
			}
			if (docker('exec', container, 'touch', stamp).status !== 0) {
				fail(`docker exec ${container} touch ${stamp} failed`);
				await pause();
				continue;
			}
		} else if (tested !== 0) {
			fail(`docker exec ${container} test -e ${stamp} failed`);
			await pause();
			continue;
		}
		let routed = false;
		while (!routed && left() > 0) {
			routed = await reachable();
			if (!routed) await pause();
		}
		if (!routed) return { ready: false, message: `${version} never answered through the proxy` };
		fail(`${version} answered through the proxy, but the deadline passed before the start check`);
		if (startedAt() === start)
			return {
				ready: true,
				message:
					tested === 0
						? `${container} is ready: stamp ${stamp} marks its start at ${start} as migrated.`
						: `${container} is ready: it logged "${MIGRATED}" since its start at ${start}, stamp ${stamp} written.`
			};
		fail(`${container} restarted during the check`);
	}
	return {
		ready: false,
		message: rotated && failure === logsFailed ? rotatedMessage(container, rotated) : failure
	};
}

export const processDeps = (endpoint: string, env: NodeJS.ProcessEnv = process.env): ReadyDeps => {
	const host = ['-H', dockerHost(endpoint)];
	return {
		docker: (args, timeoutMs) => {
			const result = spawnSync('docker', [...host, ...args], {
				encoding: 'utf8',
				timeout: timeoutMs,
				env
			});
			return {
				status: result.error || result.signal ? undefined : (result.status ?? undefined),
				output: `${result.stdout}${result.stderr}`
			};
		},
		logs: (args, timeoutMs) => {
			const child = Bun.spawn(['docker', ...host, ...args], {
				stdout: 'pipe',
				stderr: 'pipe',
				env
			});
			let timedOut = false;
			const timer = setTimeout(() => {
				timedOut = true;
				child.kill('SIGKILL');
			}, timeoutMs);
			return {
				streams: [child.stdout, child.stderr],
				exited: child.exited.then((code) => {
					clearTimeout(timer);
					return timedOut || child.signalCode ? undefined : code;
				}),
				kill: () => child.kill('SIGKILL')
			};
		},
		reachable: async (url, timeoutMs) => {
			try {
				return (await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })).ok;
			} catch {
				return false;
			}
		},
		sleep: (ms) => Bun.sleep(ms),
		now: Date.now
	};
};

if (import.meta.main) {
	const env = process.env;
	const { ready, message } = await waitForBackend(
		{ container: required(env, 'BACKEND_CONTAINER'), url: required(env, 'BACKEND_URL') },
		processDeps(required(env, 'BACKEND_ENDPOINT'))
	);
	if (ready) console.log(message);
	else {
		console.error(message);
		process.exitCode = 1;
	}
}
