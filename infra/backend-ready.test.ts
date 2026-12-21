import { describe, expect, it } from 'bun:test';
import { MIGRATED, waitForBackend, type ReadyDeps } from './backend-ready.ts';

const STARTED_AT = '2026-12-21T02:11:09.418Z';
const TARGET = { container: 'saas-starter-selfhost-backend', url: 'http://172.17.0.1:3210' };
const BEFORE_RESTART = `2026-12-21T01:58:40Z INFO ${MIGRATED}\n`;

function backend(options: {
	readonly answersAfter: number;
	readonly migratedAfter: number | undefined;
	readonly reachableAfter: number;
}) {
	let now = 0;
	const calls: string[] = [];
	const deps: ReadyDeps = {
		docker: (args) => {
			calls.push(args.join(' '));
			const [command] = args;
			if (command === 'exec') return { ok: now >= options.answersAfter, output: '' };
			if (command === 'inspect') return { ok: true, output: `${STARTED_AT}\n` };
			const since = args[args.indexOf('--since') + 1] === STARTED_AT;
			const current =
				options.migratedAfter !== undefined && now >= options.migratedAfter
					? `2026-12-21T02:11:14Z INFO ${MIGRATED}\n`
					: '';
			return { ok: true, output: since ? current : `${BEFORE_RESTART}${current}` };
		},
		reachable: async () => now >= options.reachableAfter,
		sleep: async (ms) => {
			now += ms;
		},
		now: () => now
	};
	return { deps, calls };
}

describe('backend readiness', () => {
	it('waits for /version, the migration line of this start and the public address', async () => {
		const { deps } = backend({ answersAfter: 4_000, migratedAfter: 9_000, reachableAfter: 12_000 });
		expect(await waitForBackend(TARGET, deps)).toBeUndefined();
		expect(deps.now()).toBe(12_000);
	});

	it('fails a restarted backend whose migration line belongs to its previous start', async () => {
		const { deps } = backend({ answersAfter: 0, migratedAfter: undefined, reachableAfter: 0 });
		expect(await waitForBackend(TARGET, deps, 30_000)).toBe(
			`${TARGET.container} logged no "${MIGRATED}" since its start at ${STARTED_AT}`
		);
	});

	it('fails a backend that never answers inside its container', async () => {
		const { deps, calls } = backend({
			answersAfter: Number.POSITIVE_INFINITY,
			migratedAfter: 0,
			reachableAfter: 0
		});
		expect(await waitForBackend(TARGET, deps, 30_000)).toBe(
			`${TARGET.container} never answered /version`
		);
		expect(calls.some((call) => call.startsWith('logs'))).toBe(false);
	});

	it('fails a backend the proxy does not route', async () => {
		const { deps } = backend({
			answersAfter: 0,
			migratedAfter: 0,
			reachableAfter: Number.POSITIVE_INFINITY
		});
		expect(await waitForBackend(TARGET, deps, 30_000)).toBe(
			'http://172.17.0.1:3210/version never answered through the proxy'
		);
	});
});
