import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
	MIGRATED,
	processDeps,
	rotatedMessage,
	stampPath,
	waitForBackend,
	type ReadyDeps
} from './backend-ready.ts';
import { removeTempDirs, tempDir } from './tests/temp-dirs.ts';

const START = '2026-12-21T15:45:13.884757808Z';
const RESTART = '2026-12-21T15:51:00.033560215Z';
const EARLIER = '2026-12-20T09:12:40.118204551Z';
const TARGET = { container: 'saas-starter-selfhost-backend', url: 'http://172.17.0.1:3210' };
const VERSION = 'http://172.17.0.1:3210/version';
const BOOT =
	'\u001b[2m2026-12-21T15:45:14.101Z\u001b[0m \u001b[32m INFO\u001b[0m \u001b[2mconvex_local_backend\u001b[0m\u001b[2m:\u001b[0m Starting a Convex backend\n';
const LINE = `\u001b[2m2026-12-21T15:45:14.257229Z\u001b[0m \u001b[32m INFO\u001b[0m \u001b[2mmodel::migrations\u001b[0m\u001b[2m:\u001b[0m ${MIGRATED} at 136\n`;

const stream = (text: string) => new Blob([text]).stream();

function backend(
	options: {
		readonly answersAt?: number;
		readonly migratedAt?: number;
		readonly reachableAt?: number;
		readonly stamps?: readonly string[];
		readonly restartAt?: number;
		readonly silentAfterRestart?: boolean;
		readonly status?: Partial<Record<'test' | 'touch', number>>;
		readonly logsExit?: number;
		readonly logsHidden?: boolean;
		readonly hang?: 'docker' | 'fetch';
		readonly logsTimeOutAt?: number;
		readonly tick?: number;
		readonly slowInspect?: { readonly from: number; readonly ms: number };
		readonly slowFetch?: number;
	} = {}
) {
	let now = 0;
	const calls: string[] = [];
	const timeouts: number[] = [];
	const stamps = new Set(options.stamps);
	const restartAt = options.restartAt ?? Number.POSITIVE_INFINITY;
	const start = () => (now >= restartAt ? RESTART : START);
	const migrated = (since: string) =>
		since === RESTART ? now >= restartAt + 4_000 : now >= (options.migratedAt ?? Infinity);
	const deps: ReadyDeps = {
		docker: (args, timeoutMs) => {
			calls.push(args.join(' '));
			timeouts.push(timeoutMs);
			if (options.hang === 'docker') {
				now += timeoutMs;
				return { status: undefined, output: '' };
			}
			const [command, , program] = args;
			const file = args.at(-1) ?? '';
			if (command === 'inspect') {
				if (options.slowInspect && now >= options.slowInspect.from) now += options.slowInspect.ms;
				return { status: 0, output: `${start()}\n` };
			}
			if (program === 'curl')
				return {
					status:
						now >= (options.answersAt ?? 0) && !(options.silentAfterRestart && now >= restartAt)
							? 0
							: 7,
					output: ''
				};
			if (program === 'test')
				return { status: options.status?.test ?? (stamps.has(file) ? 0 : 1), output: '' };
			const status = options.status?.touch ?? 0;
			if (status === 0) stamps.add(file);
			return { status, output: '' };
		},
		logs: (args, timeoutMs) => {
			calls.push(args.join(' '));
			timeouts.push(timeoutMs);
			if (now >= (options.logsTimeOutAt ?? Infinity)) {
				now += timeoutMs;
				return { streams: [stream(BOOT)], exited: Promise.resolve(undefined), kill: () => {} };
			}
			const since = args[args.indexOf('--since') + 1] ?? '';
			const text = options.logsHidden ? '' : `${BOOT}${migrated(since) ? LINE : ''}`;
			return {
				streams: [stream(text), stream('')],
				exited: Promise.resolve(options.logsExit ?? 0),
				kill: () => {}
			};
		},
		reachable: async (_url, timeoutMs) => {
			timeouts.push(timeoutMs);
			if (options.hang === 'fetch') {
				now += timeoutMs;
				return false;
			}
			now += options.slowFetch ?? 0;
			return now >= (options.reachableAt ?? 0);
		},
		sleep: async (ms) => {
			now += ms;
		},
		now: () => (now += options.tick ?? 0)
	};
	return {
		deps,
		calls,
		timeouts,
		stamps,
		read: () => calls.filter((call) => call.startsWith('logs'))
	};
}

const ready = (via: 'line' | 'stamp', start = START) =>
	via === 'line'
		? {
				ready: true,
				message: `${TARGET.container} is ready: it logged "${MIGRATED}" since its start at ${start}, stamp ${stampPath(start)} written.`
			}
		: {
				ready: true,
				message: `${TARGET.container} is ready: stamp ${stampPath(start)} marks its start at ${start} as migrated.`
			};

describe('backend readiness', () => {
	it('verifies a fresh start by its migration line and stamps it', async () => {
		const fake = backend({ answersAt: 4_000, migratedAt: 9_000, reachableAt: 12_000 });
		expect(await waitForBackend(TARGET, fake.deps)).toEqual(ready('line'));
		expect([...fake.stamps]).toEqual([stampPath(START)]);
		expect(fake.deps.now()).toBe(12_000);
	});

	it('fails a start that never logs its migration line and writes no stamp', async () => {
		const fake = backend();
		expect(await waitForBackend(TARGET, fake.deps, 30_000)).toEqual({
			ready: false,
			message: rotatedMessage(TARGET.container, START)
		});
		expect(fake.stamps.size).toBe(0);
	});

	it('waits for a migration line that appears 173 s after the start', async () => {
		const fake = backend({ migratedAt: 173_500 });
		expect(await waitForBackend(TARGET, fake.deps)).toEqual(ready('line'));
		expect(fake.deps.now()).toBeGreaterThanOrEqual(173_500);
		expect(fake.deps.now()).toBeLessThan(180_000);
	});

	it('accepts a stamped start whose migration line rotated out without reading logs', async () => {
		const fake = backend({ stamps: [stampPath(START)] });
		expect(await waitForBackend(TARGET, fake.deps)).toEqual(ready('stamp'));
		expect(fake.read()).toEqual([]);
	});

	it('fails a restart whose line rotated out when only an older start is stamped', async () => {
		const fake = backend({ stamps: [stampPath(EARLIER)] });
		const result = await waitForBackend(TARGET, fake.deps, 30_000);
		expect(result).toEqual({ ready: false, message: rotatedMessage(TARGET.container, START) });
		expect(result.message).toContain(`restart ${TARGET.container} once`);
	});

	it('writes no stamp when docker logs, touch or test fails', async () => {
		const failedLogs = backend({ migratedAt: 0, logsHidden: true, logsExit: 1 });
		expect(await waitForBackend(TARGET, failedLogs.deps, 10_000)).toEqual({
			ready: false,
			message: `docker logs ${TARGET.container} failed`
		});
		expect(failedLogs.stamps.size).toBe(0);

		const failedTouch = backend({ migratedAt: 0, status: { touch: 1 } });
		expect(await waitForBackend(TARGET, failedTouch.deps, 10_000)).toEqual({
			ready: false,
			message: `docker exec ${TARGET.container} touch ${stampPath(START)} failed`
		});

		const failedTest = backend({ migratedAt: 0, status: { test: 2 } });
		expect(await waitForBackend(TARGET, failedTest.deps, 10_000)).toEqual({
			ready: false,
			message: `docker exec ${TARGET.container} test -e ${stampPath(START)} failed`
		});
		expect(failedTest.read()).toEqual([]);
	});

	it('accepts a match after which docker logs exits 141', async () => {
		const fake = backend({ migratedAt: 0, logsExit: 141 });
		expect(await waitForBackend(TARGET, fake.deps)).toEqual(ready('line'));
		expect([...fake.stamps]).toEqual([stampPath(START)]);
	});

	it('starts over when the backend restarts before the proxy answers', async () => {
		const fake = backend({ stamps: [stampPath(START)], restartAt: 2_000, reachableAt: 5_000 });
		expect(await waitForBackend(TARGET, fake.deps)).toEqual(ready('line', RESTART));
		expect(fake.stamps.has(stampPath(RESTART))).toBe(true);
		expect(fake.deps.now()).toBeGreaterThanOrEqual(6_000);
	});

	it('keeps the restart instruction when reads after a complete read without the line time out', async () => {
		const fake = backend({ logsTimeOutAt: 5_000 });
		expect(await waitForBackend(TARGET, fake.deps, 30_000)).toEqual({
			ready: false,
			message: rotatedMessage(TARGET.container, START)
		});
		expect(fake.read().length).toBeGreaterThan(5);
	});

	it('keeps the restart instruction when the deadline passes before the next check runs', async () => {
		const fake = backend({ slowInspect: { from: 5_000, ms: 30_000 } });
		expect(await waitForBackend(TARGET, fake.deps, 30_000)).toEqual({
			ready: false,
			message: rotatedMessage(TARGET.container, START)
		});
		expect(fake.calls.at(-1)).toStartWith('inspect');
	});

	it('names the deadline when it passes between the proxy answer and the start check', async () => {
		const fake = backend({ stamps: [stampPath(START)], slowFetch: 30_000 });
		expect(await waitForBackend(TARGET, fake.deps, 30_000)).toEqual({
			ready: false,
			message: `${VERSION} answered through the proxy, but the deadline passed before the start check`
		});
	});

	it('drops the restart instruction once a restarted backend stops answering', async () => {
		const fake = backend({ restartAt: 3_000, silentAfterRestart: true });
		expect(await waitForBackend(TARGET, fake.deps, 30_000)).toEqual({
			ready: false,
			message: `${TARGET.container} never answered /version`
		});
		expect(fake.read().length).toBeGreaterThan(0);
	});

	it('starts no call once the remaining budget is under 1 ms', async () => {
		const fake = backend({ answersAt: Number.POSITIVE_INFINITY, tick: 1 });
		expect(await waitForBackend(TARGET, fake.deps, 3)).toEqual({
			ready: false,
			message: `${TARGET.container} never answered /version`
		});
		expect(fake.timeouts).toEqual([1]);
	});

	it('ends by the deadline when docker calls hang', async () => {
		const fake = backend({ hang: 'docker' });
		expect(await waitForBackend(TARGET, fake.deps)).toEqual({
			ready: false,
			message: `${TARGET.container} never answered /version`
		});
		expect(fake.deps.now()).toBe(180_000);
	});

	it('ends by the deadline when the proxy fetch hangs', async () => {
		const fake = backend({ answersAt: 177_500, migratedAt: 0, hang: 'fetch' });
		expect(await waitForBackend(TARGET, fake.deps)).toEqual({
			ready: false,
			message: `${VERSION} never answered through the proxy`
		});
		expect(fake.deps.now()).toBe(180_000);
	});

	it('fails a backend that never answers inside its container', async () => {
		const fake = backend({ answersAt: Number.POSITIVE_INFINITY, migratedAt: 0 });
		expect(await waitForBackend(TARGET, fake.deps, 30_000)).toEqual({
			ready: false,
			message: `${TARGET.container} never answered /version`
		});
		expect(fake.read()).toEqual([]);
	});

	it('fails a backend the proxy does not route', async () => {
		const fake = backend({ migratedAt: 0, reachableAt: Number.POSITIVE_INFINITY });
		expect(await waitForBackend(TARGET, fake.deps, 30_000)).toEqual({
			ready: false,
			message: `${VERSION} never answered through the proxy`
		});
	});
});

describe('backend readiness through the docker CLI', () => {
	afterEach(removeTempDirs);

	async function cli(logs: string, test = 'exit 1') {
		const bin = await tempDir('backend-ready-');
		const stamps = path.join(bin, 'stamps');
		await writeFile(
			path.join(bin, 'docker'),
			[
				'#!/bin/sh',
				'case "$3 $5" in',
				`  "inspect "*) echo ${START} ;;`,
				`  "exec test") ${test} ;;`,
				`  "exec touch") echo "$6" >> ${stamps} ;;`,
				`  "logs "*) ${logs} ;;`,
				'esac',
				''
			].join('\n'),
			{ mode: 0o755 }
		);
		const server = Bun.serve({ port: 0, fetch: () => new Response('0.1.0') });
		const deps = processDeps('unix:///var/run/docker.sock', {
			...process.env,
			PATH: `${bin}:${process.env.PATH}`
		});
		return {
			deps,
			url: server.url.origin,
			stamps: () => readFile(stamps, 'utf8').catch(() => ''),
			[Symbol.asyncDispose]: () => server.stop(true)
		};
	}

	const residentAfterGc = () => {
		Bun.gc(true);
		return process.memoryUsage().rss;
	};

	it('streams 100 MB of logs before the migration line', async () => {
		const dir = await tempDir('backend-logs-');
		const sent = path.join(dir, 'sent');
		const measured = path.join(dir, 'measured');
		await using fake = await cli(
			[
				`yes "$(head -c 4095 /dev/zero | tr '\\0' x)" | head -c 100000000`,
				`touch ${sent}`,
				`until [ -e ${measured} ]; do echo || exit 1; sleep 0.05; done`,
				`echo '${LINE.trim()}'`
			].join('; ')
		);
		const before = residentAfterGc();
		let settled = false;
		const readiness = waitForBackend({ ...TARGET, url: fake.url }, fake.deps, 20_000).finally(
			() => {
				settled = true;
			}
		);
		while (!settled && !existsSync(sent)) await Bun.sleep(10);
		const held = residentAfterGc() - before;
		await writeFile(measured, '');
		const result = await readiness;
		expect(held).toBeLessThan(48 * 1024 * 1024);
		expect(result.ready).toBe(true);
		expect(await fake.stamps()).toBe(`${stampPath(START)}\n`);
	}, 30_000);

	it('counts a timed-out docker call as failed whatever its exit status', async () => {
		await using fake = await cli(
			`echo '${LINE.trim()}'`,
			`trap 'kill $!; exit 0' TERM; sleep 5 & wait`
		);
		const result = await waitForBackend({ ...TARGET, url: fake.url }, fake.deps, 1_500, 100);
		expect(result).toEqual({
			ready: false,
			message: `docker exec ${TARGET.container} test -e ${stampPath(START)} failed`
		});
		expect(await fake.stamps()).toBe('');
	});
});
