import { describe, expect, it } from 'bun:test';
import { NOTE_DASH } from './rehearsal.ts';
import {
	cleanup,
	crashedRollout,
	exposure,
	failedBuild,
	firstRelease,
	nanos,
	passed,
	rollout,
	type Poll,
	type Reading,
	type Verdict
} from './selfhost.ts';

const SHA = '54c8cfcbc98d1a62d09d07f5ef8791fe154c6f3c';
const MARKER = 'selfhost-5f0c6a1e-7d2b-4c3a-9e8f-1a2b3c4d5e6f';
const CANARY = 'canary-0b6f3c1e-2a4d-4e8f-9c7b-5d1a3e6f8b20';

const line = (fqn: string, text: string, level = 'INFO') =>
	`[02:17:31.128] ${level}: [${fqn}] ${text}`;

const failing = (verdict: Verdict) =>
	verdict.parts.filter(([ok]) => !ok).map(([, observed]) => observed);

const quiet: Poll = { requests: 612, failures: [] };

describe('first release (V1)', () => {
	const query = {
		kind: 'value',
		value: { billing: { usable: true }, ai: { usable: true } }
	} as const;

	it('passes the head served through the proxy with a backend that answers', () => {
		expect(passed(firstRelease({ sha: SHA, served: SHA, query }))).toBe(true);
	});

	it('fails a proxy that points at another service', () => {
		expect(failing(firstRelease({ sha: SHA, served: null, query }))).toEqual([
			'version.json serves nothing'
		]);
	});
});

describe('second release (V2)', () => {
	const updateLog = [line('Web', 'updating'), line('Web', 'updated (41.2s)')].join('\n');
	const startFirst = {
		started: { id: 'new', state: 'running', at: '2026-12-20T12:13:29.29374933Z' },
		stopped: { id: 'old', state: 'shutdown', at: '2026-12-20T12:13:32.021371301Z' }
	};
	const release = {
		marker: MARKER,
		served: MARKER,
		log: updateLog,
		tasks: startFirst,
		poll: quiet,
		probeExit: 0,
		updateState: 'completed'
	};

	it('passes a start-first update', () => {
		expect(failing(rollout(release))).toEqual([]);
	});

	it('fails a stop-first update, whose poll stays clean behind the proxy retry', () => {
		const stopFirst = {
			started: { id: 'new', state: 'running', at: '2026-12-20T12:13:38.619695271Z' },
			stopped: { id: 'old', state: 'shutdown', at: '2026-12-20T12:13:37.282521692Z' }
		};
		expect(failing(rollout({ ...release, tasks: stopFirst }))).toEqual([
			'new task running at 2026-12-20T12:13:38.619695271Z, old task shutdown at 2026-12-20T12:13:37.282521692Z'
		]);
	});

	it('fails a replaced service', () => {
		const log = [line('Web', 'creating replacement'), line('Web', 'created (12.0s)')].join('\n');
		expect(failing(rollout({ ...release, log }))).toEqual([
			'Web not updated, creating replacement, created (12.0s)'
		]);
	});

	it('fails a failed request during the update and a rolled back update', () => {
		const poll = { requests: 598, failures: ['2026-12-20T12:13:31.004Z 502'] };
		expect(failing(rollout({ ...release, poll, updateState: 'rollback_completed' }))).toEqual([
			'poll 1 of 598 requests failed (2026-12-20T12:13:31.004Z 502)',
			'update status rollback_completed'
		]);
	});
});

describe('failed image build (V3)', () => {
	const row = (status: string, hash: string) => JSON.stringify({ status, attr: { hash } });
	const deployed: Reading = {
		rows: {
			Functions: row('updated', 'f1'),
			AfterPush: row('updated', 'a1'),
			Web: row('updated', 'w1')
		},
		image: 'saas-starter-selfhost-web-web:preview@sha256:1a2b',
		served: SHA
	};
	const notServed = { kind: 'not served', detail: 'answered 404' } as const;

	it('passes a build that fails before the push', () => {
		const log = [
			line('Prepare', 'updated (3.1s)'),
			line('WebImage', 'creating'),
			line('WebImage', `fail ${NOTE_DASH} Command exited with code 1: #18 0.412 ${MARKER}`, 'ERROR')
		].join('\n');
		const verdict = failedBuild({
			marker: MARKER,
			exit: 1,
			log,
			before: deployed,
			after: deployed,
			answer: notServed
		});
		expect(failing(verdict)).toEqual([]);
	});

	it('fails a graph that pushes the functions before it builds the image', () => {
		const log = [
			line('Functions', 'updating'),
			line('Functions', 'Pushing functions...'),
			line('WebImage', `fail ${NOTE_DASH} ${MARKER}`, 'ERROR')
		].join('\n');
		const after = { ...deployed, rows: { ...deployed.rows, Functions: row('updated', 'f2') } };
		const verdict = failedBuild({
			marker: MARKER,
			exit: 1,
			log,
			before: deployed,
			after,
			answer: { kind: 'served' }
		});
		expect(failing(verdict)).toEqual([
			'WebImage failed on the planted postbuild, Pushing functions present, AfterPush not started',
			'Functions changed',
			'planted function served'
		]);
	});
});

describe('release that fails at start (V4)', () => {
	const failedLog = line(
		'Web',
		`fail ${NOTE_DASH} Update of service "saas-starter-selfhost-web-web" ended in rollback_completed: rollback completed`,
		'ERROR'
	);

	it('passes a rolled back update', () => {
		const verdict = crashedRollout({
			exit: 1,
			log: failedLog,
			served: MARKER,
			marker: MARKER,
			poll: quiet
		});
		expect(failing(verdict)).toEqual([]);
	});

	it('fails an update that continues past its failed task', () => {
		const verdict = crashedRollout({
			exit: 0,
			log: line('Web', 'updated (61.0s)'),
			served: null,
			marker: MARKER,
			poll: { requests: 640, failures: ['2026-12-20T12:20:02.117Z 502'] }
		});
		expect(failing(verdict)).toEqual([
			'exit 0, no failed service update',
			'previous marker not served (nothing)',
			'poll 1 of 640 requests failed (2026-12-20T12:20:02.117Z 502)'
		]);
	});
});

describe('secret exposure (V5)', () => {
	const places = {
		'Docker CLI arguments': 'service update --env-add AUTH_E2E_TEST_SECRET --image web:2 web',
		'deploy logs': line('Web', 'updated (41.2s)'),
		'image history': 'RUN /bin/sh -c bun run build # buildkit',
		'stack state': '{"Web":{"status":"updated"}}'
	};

	it('passes names without values', () => {
		expect(failing(exposure({ canaries: { AUTH_E2E_TEST_SECRET: CANARY }, places }))).toEqual([]);
	});

	it('fails a service update that passes the value on the command line', () => {
		const unpatched = {
			...places,
			'Docker CLI arguments': `service update --env-add AUTH_E2E_TEST_SECRET=${CANARY} --image web:2 web`
		};
		expect(
			failing(exposure({ canaries: { AUTH_E2E_TEST_SECRET: CANARY }, places: unpatched }))
		).toEqual(['AUTH_E2E_TEST_SECRET in Docker CLI arguments']);
	});

	it('fails a run that recorded no Docker call', () => {
		expect(
			failing(
				exposure({
					canaries: { AUTH_E2E_TEST_SECRET: CANARY },
					places: { ...places, 'Docker CLI arguments': '' }
				})
			)
		).toEqual(['nothing recorded: Docker CLI arguments']);
	});
});

describe('cleanup (V6)', () => {
	it('fails a leftover volume and a removed bystander', () => {
		const verdict = cleanup({
			left: { service: [], volume: ['saas-starter-selfhost-web-proxy-data'] },
			bystander: 'absent'
		});
		expect(failing(verdict)).toEqual([
			'left volume saas-starter-selfhost-web-proxy-data',
			'bystander absent'
		]);
	});
});

describe('task times', () => {
	it('orders nanosecond times inside one second', () => {
		expect(nanos('2026-12-20T12:13:29.2Z') < nanos('2026-12-20T12:13:29.29374933Z')).toBe(true);
		expect(nanos('2026-12-20T12:13:29.29374933Z') - nanos('2026-12-20T12:13:29Z')).toBe(
			293_749_330n
		);
	});
});
