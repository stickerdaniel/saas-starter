import { describe, expect, it } from 'bun:test';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WEB_ROOT } from './app.ts';
import { INFRA_ROOT } from './alchemy-cli.ts';
import { PRODUCT } from './product.ts';
import { PLANTED_FAILURE, START_NOT_RUNNING } from './planted-migration.ts';
import { NOTE_DASH } from './tests/alchemy-lines.ts';
import {
	appOnlyRelease,
	cleanup,
	crashedRollout,
	credentialFree,
	exposure,
	failedBuild,
	failedHandler,
	failedLookups,
	failedMigration,
	firstRelease,
	handedOver,
	hostInputsOnly,
	internalReads,
	keptBackend,
	knobs,
	missingSeed,
	nanos,
	ownRoutes,
	passed,
	plantBackendSetting,
	plantThrowingHook,
	productionGate,
	recoveredStage,
	refusedImage,
	releasedWithoutState,
	replacedBackend,
	retakenService,
	rollout,
	sharedCleanup,
	signedInUpdate,
	undisturbedNeighbour,
	unservedHosts,
	type Holding,
	type Identity,
	type Knobs,
	type Poll,
	type Reading,
	type Sample,
	type Standing,
	type Verdict,
	buildImage,
	REGISTRY,
	whilePolling,
	withoutState
} from './selfhost.ts';
import { resolveStage } from './stage.ts';

const SHA = '54c8cfcbc98d1a62d09d07f5ef8791fe154c6f3c';
const MARKER = 'selfhost-5f0c6a1e-7d2b-4c3a-9e8f-1a2b3c4d5e6f';
const CANARY = 'canary-0b6f3c1e-2a4d-4e8f-9c7b-5d1a3e6f8b20';

const externalStage = () =>
	resolveStage(
		'selfhost-external',
		{
			DEPLOY_DOCKER_ENDPOINT: 'unix:///var/run/docker.sock',
			DEPLOY_ORIGIN: 'http://localhost:8088',
			CONVEX_SELF_HOSTED_URL: 'http://172.17.0.1:3210',
			CONVEX_SELF_HOSTED_SITE_URL: 'http://172.17.0.1:3211',
			CONVEX_SELF_HOSTED_ADMIN_KEY: 'admin-key'
		},
		(_kind, platformUrl) => platformUrl
	);

const line = (fqn: string, text: string, level = 'INFO') =>
	`[02:17:31.128] ${level}: [${fqn}] ${text}`;

const failing = (verdict: Verdict) =>
	verdict.parts.filter(([ok]) => !ok).map(([, observed]) => observed);

const sample = (at: string, ms: number, outcome: number | string): Sample => ({
	at: Date.parse(at),
	ms,
	outcome
});

const quiet: Poll = {
	samples: Array.from({ length: 612 }, (_, index) => ({
		at: Date.parse('2026-12-20T12:13:00.000Z') + index * 100,
		ms: 4,
		outcome: 200
	}))
};

describe('first release (V1)', () => {
	const query = {
		kind: 'value',
		value: { billing: { usable: true }, ai: { usable: true } }
	} as const;

	it('passes the head served through the proxy with a backend that answers', () => {
		expect(passed(firstRelease({ sha: SHA, served: SHA, encoding: 'zstd', query }))).toBe(true);
	});

	it('fails a proxy that points at another service', () => {
		expect(failing(firstRelease({ sha: SHA, served: null, encoding: 'zstd', query }))).toEqual([
			'version.json serves nothing'
		]);
	});

	it('fails a proxy that sends the page uncompressed', () => {
		expect(failing(firstRelease({ sha: SHA, served: SHA, encoding: null, query }))).toEqual([
			'the landing page arrives with content-encoding none'
		]);
	});

	it('fails a backend whose Node action does not run', () => {
		const node = { kind: 'not served', detail: 'answered 500' } as const;
		expect(failing(firstRelease({ sha: SHA, served: SHA, encoding: 'zstd', query, node }))).toEqual(
			['Node action answered 500']
		);
		const isolate = { kind: 'value', value: null } as const;
		expect(
			failing(firstRelease({ sha: SHA, served: SHA, encoding: 'zstd', query, node: isolate }))
		).toEqual(['Node action answered null']);
		const ran = { kind: 'value', value: 'node v22.21.1' } as const;
		expect(
			failing(firstRelease({ sha: SHA, served: SHA, encoding: 'zstd', query, node: ran }))
		).toEqual([]);
	});

	it('fails a release that serves another image than the passed one', () => {
		const passedImage = '127.0.0.1:5000/saas-starter-selfhost-external-web@sha256:9f1c';
		expect(
			failing(
				firstRelease({
					sha: SHA,
					served: SHA,
					encoding: 'zstd',
					query,
					image: { expected: passedImage, actual: 'saas-starter-selfhost-external-web:2' }
				})
			)
		).toEqual([`service image saas-starter-selfhost-external-web:2, passed ${passedImage}`]);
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
		updateState: 'completed',
		updateStarted: '2026-12-20T12:13:27.512480221Z'
	};
	const pollText = (verdict: Verdict) =>
		verdict.parts.map(([, observed]) => observed).find((observed) => observed.startsWith('poll'));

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
		const poll = {
			samples: [
				sample('2026-12-20T12:13:31.004Z', 3, 502),
				sample('2026-12-20T12:13:31.104Z', 4, 200)
			]
		};
		expect(failing(rollout({ ...release, poll, updateState: 'rollback_completed' }))).toEqual([
			'poll 1 of 2 requests since the update started failed (2026-12-20T12:13:31.004Z 502 after 3 ms)',
			'update status rollback_completed'
		]);
	});

	it('fails a request that was in flight when the update started', () => {
		const poll = {
			samples: [
				sample('2026-12-20T12:13:20.000Z', 10_000, 'TimeoutError'),
				sample('2026-12-20T12:13:30.100Z', 4, 200)
			]
		};
		expect(failing(rollout({ ...release, poll }))).toEqual([
			'poll 1 of 2 requests since the update started failed (2026-12-20T12:13:20.000Z TimeoutError after 10000 ms)'
		]);
	});

	it('passes a request that failed before the update started and names it', () => {
		const poll = {
			samples: [
				sample('2026-12-20T12:12:21.150Z', 10_000, 'TimeoutError'),
				sample('2026-12-20T12:13:27.400Z', 4, 200),
				sample('2026-12-20T12:13:27.600Z', 4, 200)
			]
		};
		const verdict = rollout({ ...release, poll });
		expect(failing(verdict)).toEqual([]);
		expect(pollText(verdict)).toBe(
			'poll 0 of 1 requests since the update started failed, 1 before it (2026-12-20T12:12:21.150Z TimeoutError after 10000 ms)'
		);
	});

	it('judges every request when the service reports no update', () => {
		const poll = {
			samples: [
				sample('2026-12-20T12:12:21.150Z', 10_000, 'TimeoutError'),
				sample('2026-12-20T12:13:27.600Z', 4, 200)
			]
		};
		expect(
			failing(rollout({ ...release, poll, updateState: undefined, updateStarted: undefined }))
		).toEqual([
			'poll 1 of 2 requests failed (2026-12-20T12:12:21.150Z TimeoutError after 10000 ms)',
			'update status absent'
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

	it('fails a failed build that still wrote backend variables', () => {
		const log = line('WebImage', `fail ${NOTE_DASH} ${MARKER}`, 'ERROR');
		const before = { SITE_URL: 'http://172.17.0.1:8080', CAPABILITY_PROFILE: 'preview' };
		const verdict = failedBuild({
			marker: MARKER,
			exit: 1,
			log,
			before: deployed,
			after: deployed,
			answer: notServed,
			variables: { before, after: { ...before, SITE_URL: 'http://172.17.0.1:8081' } }
		});
		expect(failing(verdict)).toEqual(['backend variables changed: SITE_URL']);
	});
});

describe('refused web image (V13, V14)', () => {
	const repo = `${REGISTRY}/saas-starter-selfhost-external-web`;
	const missing = `${repo}@sha256:${'0'.repeat(64)}`;
	const wrong = `${repo}@sha256:11b5d9f72196839f9aafd42c10daeccc75243ac791fc036425c7bf7d7df9cb12`;
	const other = '1'.padStart(40, '0');
	const pullFailed = `web image ${missing}: pull failed`;
	const otherCommit = `web image ${wrong}: revision ${other} is not ${SHA}`;
	const row = (hash: string) => JSON.stringify({ status: 'updated', attr: { hash } });
	const deployed: Reading = {
		rows: { Functions: row('f1'), AfterPush: row('a1'), Web: row('w1') },
		image: `${repo}@sha256:696bab1a1db287dd14babc890171acc7af7f019472b8de1a51f72488e4d9269d`,
		served: SHA
	};
	const kept = {
		exit: 1,
		before: deployed,
		after: deployed,
		answer: { kind: 'not served', detail: 'answered 404' }
	} as const;
	const refused = (diagnostic: string, cause: string) =>
		[
			line('Prepare', 'updated (12.4s)'),
			line('WebImage', 'updating'),
			line('WebImage', cause),
			line('WebImage', diagnostic),
			line('AfterPush', `fail ${NOTE_DASH} CommandError: ${cause}`, 'ERROR'),
			line('Functions', `fail ${NOTE_DASH} CommandError: ${cause}`, 'ERROR'),
			line('WebImage', `fail ${NOTE_DASH} CommandError: ${cause} (811ms)`, 'ERROR')
		].join('\n');
	const notFound = `Error response from daemon: failed to resolve reference "${missing}": not found`;

	it('passes an unpullable digest that stops the release at the check', () => {
		const log = refused(pullFailed, notFound);
		expect(failing(refusedImage('V13', { ...kept, log, refusal: pullFailed }))).toEqual([]);
	});

	it('passes an image from another commit that stops the release at the check', () => {
		const log = refused(otherCommit, otherCommit);
		expect(failing(refusedImage('V14', { ...kept, log, refusal: otherCommit }))).toEqual([]);
	});

	it('fails a pull failure offered as the revision check', () => {
		const log = refused(pullFailed, notFound);
		expect(failing(refusedImage('V14', { ...kept, log, refusal: otherCommit }))).toEqual([
			`Prepare finished, WebImage started and did not print "${otherCommit}", Pushing functions absent, AfterPush not started`
		]);
	});

	it('fails a release that stopped in Prepare before the check', () => {
		const log = [
			line('Prepare', 'updating'),
			line('Prepare', `fail ${NOTE_DASH} The command exited with code 7`, 'ERROR'),
			line('WebImage', `fail ${NOTE_DASH} The command exited with code 7`, 'ERROR')
		].join('\n');
		expect(failing(refusedImage('V13', { ...kept, log, refusal: pullFailed }))).toEqual([
			`Prepare did not finish, WebImage not started and did not print "${pullFailed}", Pushing functions absent, AfterPush not started`
		]);
	});

	it('fails a check that does not wait for a failing Prepare', () => {
		const log = [
			line('Prepare', 'updating'),
			line('WebImage', 'updating'),
			line('WebImage', pullFailed),
			line('Prepare', `fail ${NOTE_DASH} The command exited with code 7`, 'ERROR'),
			line('WebImage', `fail ${NOTE_DASH} CommandError: ${notFound}`, 'ERROR')
		].join('\n');
		expect(failing(refusedImage('V13', { ...kept, log, refusal: pullFailed }))).toEqual([
			`Prepare did not finish, WebImage started and printed "${pullFailed}", Pushing functions absent, AfterPush not started`
		]);
	});

	it('fails a check that runs beside the function push', () => {
		const log = [
			line('Prepare', 'updated (12.4s)'),
			line('WebImage', 'updating'),
			line('Functions', 'Pushing functions...'),
			line('AfterPush', 'updating'),
			line('WebImage', pullFailed),
			line('WebImage', `fail ${NOTE_DASH} CommandError: ${notFound}`, 'ERROR')
		].join('\n');
		const after = { ...deployed, rows: { ...deployed.rows, Functions: row('f2') } };
		const verdict = refusedImage('V13', {
			...kept,
			log,
			after,
			answer: { kind: 'served' },
			refusal: pullFailed
		});
		expect(failing(verdict)).toEqual([
			`Prepare finished, WebImage started and printed "${pullFailed}", Pushing functions present, AfterPush started`,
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
			poll: { samples: [sample('2026-12-20T12:20:02.117Z', 5, 502)] }
		});
		expect(failing(verdict)).toEqual([
			'exit 0, no failed service update',
			'previous marker not served (nothing)',
			'poll 1 of 1 requests failed (2026-12-20T12:20:02.117Z 502 after 5 ms)'
		]);
	});
});

describe('release whose handler fails (V16)', () => {
	const OTHER = 'selfhost-3d2c1b0a-9f8e-4d7c-8b6a-5f4e3d2c1b0a';
	const rolledBack = {
		exit: 1,
		marker: MARKER,
		served: MARKER,
		updateState: 'rollback_completed',
		updateStarted: '2026-12-22T10:01:07.764748926Z',
		updateCompleted: '2026-12-22T10:02:24.86118773Z',
		startedBefore: '2026-12-22T09:55:12.104331207Z',
		tasks: { before: 'ljogavvabiegdmb96z5lxb1wc', after: 'ljogavvabiegdmb96z5lxb1wc' },
		poll: { samples: [sample('2026-12-22T10:02:23.300Z', 9, 200)] }
	};

	it('passes a rollback of this release that keeps the task and every request', () => {
		expect(failing(failedHandler(rolledBack))).toEqual([]);
	});

	it.each([
		['a deploy that succeeds', { exit: 0 }, 'exit 0'],
		['a served faulty release', { served: OTHER }, `previous marker not served (${OTHER})`],
		[
			'a rollback that pauses',
			{ updateState: 'rollback_paused' },
			'update status rollback_paused at 2026-12-22T10:02:24.86118773Z'
		],
		[
			'the rollback of an earlier release',
			{ startedBefore: rolledBack.updateStarted },
			`update started ${rolledBack.updateStarted}, the one before ${rolledBack.updateStarted}`
		],
		[
			'a replaced task',
			{ tasks: { ...rolledBack.tasks, after: 'wpsb61t470kl1r7ks5gtbm8ms' } },
			'running task ljogavvabiegdmb96z5lxb1wc -> wpsb61t470kl1r7ks5gtbm8ms'
		],
		[
			'a failed request',
			{
				poll: {
					samples: [...rolledBack.poll.samples, sample('2026-12-22T10:02:23.400Z', 6, 500)]
				}
			},
			'poll 1 of 2 requests since the update started failed (2026-12-22T10:02:23.400Z 500 after 6 ms)'
		]
	])('fails %s', (_case, change, observed) => {
		expect(failing(failedHandler({ ...rolledBack, ...change }))).toEqual([observed]);
	});

	it('refuses a hooks file the throwing hook does not fit', () => {
		const file = path.join(WEB_ROOT, 'src', 'hooks.server.ts');
		const throwing = plantThrowingHook(readFileSync(file, 'utf8'), MARKER);
		expect(throwing).toContain(MARKER);
		expect(() => plantThrowingHook(throwing.replace('= sequence(', '= chain('), MARKER)).toThrow(
			'no longer matches the plant'
		);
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

	it('fails a secret that has no value to search for', () => {
		expect(
			failing(exposure({ canaries: { AUTH_E2E_TEST_SECRET: CANARY, 'admin key': '' }, places }))
		).toEqual(['no value to search for admin key']);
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

const BACKEND_ID = 'c0f1e2d3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1';
const appRelease = [
	'Plan: 4 to update, 6 tasks',
	line('AdminKey', 'noop'),
	line('Backend', 'noop'),
	line('BackendData', 'noop'),
	line('Functions', 'update'),
	line('Proxy', 'noop'),
	line('Web', 'update'),
	'',
	line('Web', 'updating'),
	line('Web', 'updated (38.4s)')
].join('\n');

describe('kept backend (V7)', () => {
	it('passes a release that keeps the backend and the session', () => {
		const verdict = keptBackend({
			log: appRelease,
			before: { signedIn: true },
			after: { signedIn: true }
		});
		expect(failing(verdict)).toEqual([]);
	});

	it('fails a release that replaces the backend and loses the session', () => {
		const log = appRelease
			.replace(line('Backend', 'noop'), line('Backend', 'replace'))
			.replace(line('AdminKey', 'noop'), line('AdminKey', 'update'));
		const verdict = keptBackend({ log, before: { signedIn: true }, after: { signedIn: false } });
		expect(failing(verdict)).toEqual([
			'plan Backend replace, AdminKey update',
			'session written before the release read before, not read after'
		]);
	});
});

describe('backend and web knobs (V8)', () => {
	const knobsRead: Knobs = {
		backend: {
			memory: 4_294_967_296,
			memorySwap: 4_294_967_296,
			stopSignal: 'SIGINT',
			annotation: 'uint64 0',
			environment: ['DISABLE_BEACON=true', 'INSTANCE_NAME=saas-starter-selfhost'],
			swapAtStart: '0',
			swapAfterReload: '0'
		},
		web: { limits: { memory: 1_073_741_824, init: true }, swapAtStart: '0' }
	};
	const expected = {
		backendMemory: 4_294_967_296,
		webMemory: 1_073_741_824,
		environment: { DISABLE_BEACON: 'true' }
	};

	it('passes a backend and a web task without swap', () => {
		expect(failing(knobs(knobsRead, expected))).toEqual([]);
	});

	it('fails a backend that runs below the product memory limit', () => {
		const backend = { ...knobsRead.backend, memory: 2_147_483_648, memorySwap: 2_147_483_648 };
		expect(failing(knobs({ ...knobsRead, backend }, expected))).toEqual([
			'backend Memory 2147483648, MemorySwap 2147483648'
		]);
	});

	it('fails a backend whose swap limit a daemon-reload resets', () => {
		const backend = {
			...knobsRead.backend,
			annotation: undefined,
			swapAfterReload: 'max'
		};
		expect(failing(knobs({ ...knobsRead, backend }, expected))).toEqual([
			'backend MemorySwapMax annotation absent',
			'backend memory.swap.max 0 at start, max after daemon-reload'
		]);
	});

	it('fails a web service without its limits and a backend without its product environment', () => {
		const observed: Knobs = {
			backend: { ...knobsRead.backend, memorySwap: 8_589_934_592, stopSignal: '', environment: [] },
			web: { limits: { memory: 0, init: false }, swapAtStart: 'max' }
		};
		expect(failing(knobs(observed, expected))).toEqual([
			'backend Memory 4294967296, MemorySwap 8589934592',
			'backend StopSignal unset',
			'backend environment lacks DISABLE_BEACON',
			'web service memory limit 0, init false',
			'web task memory.swap.max max at start'
		]);
	});
});

describe('credential-free deploy (V9)', () => {
	it('passes a job without cloud credentials', () => {
		const verdict = credentialFree({
			names: ['DOCKER_HOST', 'CONVEX_INSTANCE_SECRET', 'CONVEX_SELF_HOSTED_ADMIN_KEY'],
			deployed: true
		});
		expect(failing(verdict)).toEqual([]);
	});

	it('fails a job that holds a Cloudflare token and a Convex deploy token', () => {
		const verdict = credentialFree({
			names: ['CLOUDFLARE_API_TOKEN', 'CONVEX_ACCESS_TOKEN', 'DOCKER_HOST'],
			deployed: false
		});
		expect(failing(verdict)).toEqual([
			'set: CLOUDFLARE_API_TOKEN, CONVEX_ACCESS_TOKEN',
			'first deploy serves nothing'
		]);
	});
});

describe('application-only release (V10)', () => {
	const kept: Identity = {
		backend: BACKEND_ID,
		image: 'sha256:3f80ac31cae0',
		data: '2026-12-21T02:11:09Z',
		proxy: 'a6a669eb991b',
		proxyData: '2026-12-21T02:11:08Z'
	};

	it('passes a release that leaves the backend, its volume and the proxy alone', () => {
		expect(failing(appOnlyRelease({ log: appRelease, before: kept, after: kept }))).toEqual([]);
	});

	it('fails a release that recreates the proxy and the volume', () => {
		const log = appRelease
			.replace(line('Proxy', 'noop'), line('Proxy', 'update'))
			.replace(line('BackendData', 'noop'), line('BackendData', 'replace'));
		const after = { ...kept, data: '2026-12-21T02:19:44Z', proxy: '5d0e1f2a3b4c' };
		expect(failing(appOnlyRelease({ log, before: kept, after }))).toEqual([
			'data 2026-12-21T02:11:09Z -> 2026-12-21T02:19:44Z',
			'proxy a6a669eb991b -> 5d0e1f2a3b4c',
			'plan Backend noop, BackendData replace, Proxy update'
		]);
	});
});

const RECOVERED = 'selfhost-0c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
const OTHER_ID = '1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2c';
const LATER = '2026-12-22T10:29:17Z';
const standing: Standing = {
	backend: BACKEND_ID,
	image: 'sha256:3f80ac31cae0',
	data: '2026-12-22T09:52:44Z',
	proxy: 'a6a669eb991b',
	proxyData: '2026-12-22T09:52:43Z',
	served: MARKER,
	task: 'ljogavvabiegdmb96z5lxb1wc',
	signedIn: true
};

describe('lost state of a managed stage (V17)', () => {
	const refusal = (fqn: string, volume = fqn) =>
		line(
			fqn,
			`fail ${NOTE_DASH} OwnedBySomeoneElse: Cannot adopt resource '${volume}' (Docker.Volume): it exists in the cloud but is not owned by this stack/stage/logical-id. Re-run with \`--adopt\` (or wrap the effect in \`adopt(true)\`) to take it over. (66ms)`,
			'ERROR'
		);
	const refusedLog = [
		line('BackendData', 'create'),
		line('Engine', 'adopted'),
		line('ProxyData', 'create'),
		refusal('Proxy', 'ProxyData'),
		refusal('ProxyData'),
		refusal('Backend', 'BackendData'),
		refusal('BackendData')
	].join('\n');
	const settled = ['Backend', 'BackendData', 'Proxy', 'ProxyData'].map((fqn) => line(fqn, 'noop'));
	const refused = { exit: 1, log: refusedLog, after: standing };
	const adopted = {
		exit: 0,
		marker: RECOVERED,
		after: { ...standing, served: RECOVERED, task: 'wpsb61t470kl1r7ks5gtbm8ms' },
		probeExit: 0
	};
	const recovery = {
		before: standing,
		refused,
		adopted,
		next: { exit: 0, log: settled.join('\n') }
	};

	it('passes a refusal that changes nothing and an adoption that keeps the data', () => {
		expect(failing(recoveredStage(recovery))).toEqual([]);
	});

	it.each<[string, Partial<typeof refused>, string]>([
		[
			'a deploy without state that succeeds',
			{ exit: 0 },
			'exit 0 without state, refused BackendData and ProxyData'
		],
		[
			'a deploy that takes the proxy volume over',
			{ log: refusedLog.replace(refusal('ProxyData'), line('ProxyData', 'created (58ms)')) },
			'exit 1 without state, did not refuse ProxyData'
		],
		[
			'a refused deploy that replaces the web task',
			{ after: { ...standing, task: adopted.after.task } },
			`refused task ${standing.task} -> ${adopted.after.task}`
		],
		[
			'a refused deploy that changes the served release',
			{ after: { ...standing, served: null } },
			`refused served ${MARKER} -> unknown`
		],
		[
			'a refused deploy that loses the session',
			{ after: { ...standing, signedIn: false } },
			'session read before, not read after the refusal'
		]
	])('fails %s', (_case, change, observed) => {
		const verdict = recoveredStage({ ...recovery, refused: { ...refused, ...change } });
		expect(failing(verdict)).toEqual([observed]);
	});

	it.each(['backend', 'image', 'data', 'proxy', 'proxyData'] as const)(
		'fails a refused deploy that changes %s',
		(key) => {
			const after = { ...standing, [key]: LATER };
			expect(failing(recoveredStage({ ...recovery, refused: { ...refused, after } }))).toEqual([
				`refused ${key} ${standing[key]} -> ${LATER}`
			]);
		}
	);

	it.each<[string, Partial<typeof adopted>, string]>([
		['an adoption that exits red', { exit: 1 }, 'exit 1 with adoption'],
		[
			'an adoption that serves the previous release',
			{ after: { ...adopted.after, served: MARKER } },
			`its marker not served (${MARKER})`
		],
		['an adoption the probe rejects', { probeExit: 1 }, 'probe exit 1'],
		[
			'an adoption that creates the backend volume again',
			{ after: { ...adopted.after, data: LATER } },
			`adopted data ${standing.data} -> ${LATER}`
		],
		[
			'an adoption that creates the proxy volume again',
			{ after: { ...adopted.after, proxyData: LATER } },
			`adopted proxyData ${standing.proxyData} -> ${LATER}`
		],
		[
			'an adoption that loses the session',
			{ after: { ...adopted.after, signedIn: false } },
			'session read before, not read after the adoption'
		]
	])('fails %s', (_case, change, observed) => {
		const verdict = recoveredStage({ ...recovery, adopted: { ...adopted, ...change } });
		expect(failing(verdict)).toEqual([observed]);
	});

	it('fails a next deploy that still changes the backend', () => {
		const log = recovery.next.log.replace(line('Backend', 'noop'), line('Backend', 'update'));
		expect(failing(recoveredStage({ ...recovery, next: { exit: 1, log } }))).toEqual([
			'exit 1 of the next deploy',
			'plan Backend update, BackendData noop, Proxy noop, ProxyData noop'
		]);
	});
});

describe('lost state of an external stage (V17)', () => {
	const SERVICE = 'mt5aya7tx3odc1v0q8s2k4wze';
	const retaken = {
		exit: 0,
		marker: RECOVERED,
		served: RECOVERED,
		service: { before: SERVICE, after: SERVICE },
		probeExit: 0
	};

	it('passes a deploy that takes its own service over', () => {
		expect(failing(retakenService(retaken))).toEqual([]);
	});

	it.each<[string, Partial<typeof retaken>, string]>([
		['a refused deploy', { exit: 1 }, 'exit 1 without state or adoption'],
		[
			'a service created again',
			{ service: { before: SERVICE, after: 'muhityaodxbq' } },
			`service ${SERVICE} -> muhityaodxbq`
		],
		[
			'a deploy that serves the previous release',
			{ served: MARKER },
			`its marker not served (${MARKER})`
		],
		['a deploy the probe rejects', { probeExit: 1 }, 'probe exit 1']
	])('fails %s', (_case, change, observed) => {
		expect(failing(retakenService({ ...retaken, ...change }))).toEqual([observed]);
	});
});

describe('stage state set aside (V17)', () => {
	const inStage = async (body: (dir: string, aside: string) => Promise<void>) => {
		const root = mkdtempSync(path.join(tmpdir(), 'selfhost-state-'));
		const dir = path.join(root, 'state', 'selfhost');
		mkdirSync(dir, { recursive: true });
		writeFileSync(path.join(dir, 'Backend.json'), 'original');
		try {
			await body(dir, path.join(root, 'aside', 'selfhost'));
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	};
	const deployWithout = (dir: string, exit: number) => async () => {
		expect(existsSync(dir)).toBe(false);
		mkdirSync(dir);
		writeFileSync(path.join(dir, 'Engine.json'), 'partial');
		return { exit };
	};

	it('keeps the state of a recovery and drops the original', () =>
		inStage(async (dir, aside) => {
			expect(await withoutState(dir, aside, deployWithout(dir, 0))).toEqual({ exit: 0 });
			expect(readdirSync(dir)).toEqual(['Engine.json']);
			expect(existsSync(aside)).toBe(false);
		}));

	it('puts the original back after a failed recovery', () =>
		inStage(async (dir, aside) => {
			await withoutState(dir, aside, deployWithout(dir, 1));
			expect(readdirSync(dir)).toEqual(['Backend.json']);
			expect(existsSync(aside)).toBe(false);
		}));

	it('puts the original back when a step throws', () =>
		inStage(async (dir, aside) => {
			const failed = withoutState(dir, aside, async () => {
				await deployWithout(dir, 0)();
				throw new Error('docker service inspect exited 1');
			});
			await expect(failed).rejects.toThrow('docker service inspect exited 1');
			expect(readdirSync(dir)).toEqual(['Backend.json']);
		}));
});

describe('changed backend setting (V18)', () => {
	const interrupted: Poll = {
		samples: [
			sample('2026-12-22T10:27:49.900Z', 4, 200),
			sample('2026-12-22T10:27:50.000Z', 4, 200),
			sample('2026-12-22T10:27:50.100Z', 3, 502),
			sample('2026-12-22T10:27:55.000Z', 10_000, 'TimeoutError'),
			sample('2026-12-22T10:28:02.400Z', 104, 200),
			sample('2026-12-22T10:28:02.600Z', 4, 200)
		]
	};
	const replaced = {
		exit: 0,
		log: [
			line('Backend', 'replace'),
			line('BackendData', 'noop'),
			line('Backend', 'creating replacement'),
			line('Backend', 'created (11.7s)')
		].join('\n'),
		before: standing,
		after: { ...standing, backend: OTHER_ID },
		probeExit: 0,
		poll: interrupted
	};

	it('passes a replaced container on the same volume and records the interruption', () => {
		const verdict = replacedBackend(replaced);
		expect(failing(verdict)).toEqual([]);
		expect(verdict.parts.map(([, observed]) => observed)).toContain(
			'Convex origin answered no request for 12.5 s from 2026-12-22T10:27:50.004Z'
		);
	});

	it.each<[string, Partial<typeof replaced>, string]>([
		['a deploy that exits red', { exit: 1 }, 'exit 1'],
		[
			'a plan that replaces the volume',
			{ log: replaced.log.replace(line('BackendData', 'noop'), line('BackendData', 'replace')) },
			'plan Backend replace, BackendData replace'
		],
		[
			'a backend that keeps its container',
			{ after: standing },
			`backend ${BACKEND_ID} -> ${BACKEND_ID}`
		],
		[
			'another backend image',
			{ after: { ...replaced.after, image: 'sha256:11b5d9f72196' } },
			'image sha256:3f80ac31cae0 -> sha256:11b5d9f72196'
		],
		[
			'a volume created again',
			{ after: { ...replaced.after, data: LATER } },
			`data ${standing.data} -> ${LATER}`
		],
		[
			'a backend that starts without the session',
			{ after: { ...replaced.after, signedIn: false } },
			'session read before, not read after the replacement'
		],
		['a deploy the probe rejects', { probeExit: 1 }, 'probe exit 1'],
		[
			'a backend that never answers again',
			{ poll: { samples: interrupted.samples.slice(0, 4) } },
			'Convex origin did not answer again'
		]
	])('fails %s', (_case, change, observed) => {
		expect(failing(replacedBackend({ ...replaced, ...change }))).toEqual([observed]);
	});

	it('adds one backend variable and changes no other product setting', async () => {
		const source = readFileSync(path.join(INFRA_ROOT, 'product.ts'), 'utf8');
		const dir = mkdtempSync(path.join(tmpdir(), 'selfhost-product-'));
		const file = path.join(dir, 'product.ts');
		writeFileSync(file, plantBackendSetting(source));
		try {
			const { PRODUCT: planted } = (await import(file)) as { PRODUCT: typeof PRODUCT };
			const { environment, ...backend } = planted.backend;
			const { environment: shipped, ...shippedBackend } = PRODUCT.backend;
			expect(Object.keys(environment)).toHaveLength(Object.keys(shipped).length + 1);
			expect(environment).toMatchObject(shipped);
			expect(backend).toEqual(shippedBackend);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
		expect(() => plantBackendSetting(source.replace('\tenvironment: {', '\tenv: {'))).toThrow(
			'infra/product.ts no longer matches the plant'
		);
	});
});

describe('failure after the push (V11)', () => {
	const IMAGE = 'saas-starter-selfhost-web:preview@sha256:1a2b';
	const failedAfterPush = [
		line('Functions', 'updating'),
		line('Functions', 'Pushing functions...'),
		line('AfterPush', `fail ${NOTE_DASH} ${PLANTED_FAILURE}`, 'ERROR')
	].join('\n');
	const kept = {
		exit: 1,
		log: failedAfterPush,
		before: { image: IMAGE, marker: MARKER },
		after: { image: IMAGE, served: MARKER },
		recovery: { exit: 0, marker: RECOVERED, served: RECOVERED }
	};

	it('passes a kept web release and a recovering next release', () => {
		const verdict = failedMigration(kept);
		expect(failing(verdict)).toEqual([]);
		const finished = failedAfterPush.replace(PLANTED_FAILURE, START_NOT_RUNNING);
		expect(failing(failedMigration({ ...kept, log: finished }))).toEqual([]);
		expect(
			failing(failedMigration({ ...kept, log: finished.replace(START_NOT_RUNNING, 'timeout') }))
		).toEqual([
			'exit 1, Pushing functions present, AfterPush did not fail on the planted migration'
		]);
	});

	it('fails a release that publishes the web before the failed gate', () => {
		const verdict = failedMigration({
			exit: 1,
			log: failedAfterPush,
			before: { image: IMAGE, marker: MARKER },
			after: { image: 'saas-starter-selfhost-web:preview@sha256:3c4d', served: null },
			recovery: { exit: 1, marker: RECOVERED, served: MARKER }
		});
		expect(failing(verdict)).toEqual([
			'image saas-starter-selfhost-web:preview@sha256:1a2b -> saas-starter-selfhost-web:preview@sha256:3c4d, previous marker not served (nothing)',
			`recovery exit 1, its marker not served (${MARKER})`
		]);
	});
});

describe('preview without its seed (V15)', () => {
	const COMMAND =
		'bun apps/web/scripts/release/after-push.ts --preview-site-url http://localhost:8088 --require-seed';
	const REFUSAL =
		'[command_failed] Preview admin seeding failed. Check that PREVIEW_ADMIN_PASSWORD in the environment of the deploy is set and has at most 256 characters.';
	const push = [line('Functions', 'updating'), line('Functions', 'Pushing functions...')];
	const refused = {
		exit: 1,
		log: [
			...push,
			line('AfterPush', 'Seeding preview admin user...'),
			line('AfterPush', REFUSAL),
			line('AfterPush', `fail ${NOTE_DASH} CommandError: Failed to execute command "${COMMAND}"`)
		].join('\n'),
		marker: MARKER,
		served: MARKER,
		recovery: { exit: 0, served: MARKER }
	};

	it('passes a refused preview whose next release has the password', () => {
		expect(failing(missingSeed(refused))).toEqual([]);
	});

	it('fails a gate that only warns about the failed seed', () => {
		const other = 'selfhost-7e6d5c4b-3a29-4180-9f8e-7d6c5b4a3928';
		const log = [
			...push,
			line(
				'AfterPush',
				'Warning: Preview admin seeding failed (non-blocking). Set PREVIEW_ADMIN_PASSWORD as a Convex preview default env var (bunx convex env default set --type preview).'
			),
			line('AfterPush', 'updated (2.0s)')
		].join('\n');
		expect(failing(missingSeed({ ...refused, exit: 0, log, served: other }))).toEqual([
			'exit 0, Pushing functions present, AfterPush did not refuse the preview without a seeded admin',
			`previous marker not served (${other})`
		]);
	});

	it('fails a release that stops before the push', () => {
		const log = line('Prepare', `fail ${NOTE_DASH} The command exited with code 1`, 'ERROR');
		expect(failing(missingSeed({ ...refused, log }))).toEqual([
			'exit 1, Pushing functions absent, AfterPush did not refuse the preview without a seeded admin'
		]);
	});

	it('fails a release that another gate stops after the push', () => {
		const log = refused.log.replace(REFUSAL, `[configuration] ${PLANTED_FAILURE}`);
		expect(failing(missingSeed({ ...refused, log }))).toEqual([
			'exit 1, Pushing functions present, AfterPush did not refuse the preview without a seeded admin'
		]);
	});

	it('fails a preview that stays down once the password is back', () => {
		const recovery = { exit: 1, served: null };
		expect(failing(missingSeed({ ...refused, recovery }))).toEqual([
			'recovery exit 1, its marker not served (nothing)'
		]);
	});
});

describe('production gates (V12)', () => {
	const ORIGIN = 'https://selfhost-external.example.test';
	const refused = [
		line('Prepare', 'creating'),
		line(
			'Prepare',
			`fail ${NOTE_DASH} [configuration] Convex provider configuration is incomplete or invalid for its capability profile.`,
			'ERROR'
		)
	].join('\n');

	it('passes stack-owned variables and a refused release', () => {
		const verdict = productionGate({
			origin: ORIGIN,
			stored: { SITE_URL: ORIGIN, CAPABILITY_PROFILE: 'production' },
			exit: 1,
			log: refused
		});
		expect(failing(verdict)).toEqual([]);
	});

	it('fails a release that Prepare stops for another reason', () => {
		const verdict = productionGate({
			origin: ORIGIN,
			stored: { SITE_URL: ORIGIN, CAPABILITY_PROFILE: 'production' },
			exit: 1,
			log: [
				line('Prepare', 'creating'),
				line(
					'Prepare',
					`fail ${NOTE_DASH} [command] Failed to list Convex environment variables.`,
					'ERROR'
				)
			].join('\n')
		});
		expect(failing(verdict)).toEqual([
			'exit 1, Prepare did not refuse the backend without RESEND_API_KEY, Pushing functions absent'
		]);
	});

	it('fails a backend that keeps a hand-set profile and a gate that pushes anyway', () => {
		const log = [
			line('Prepare', 'updated (2.4s)'),
			line('Functions', 'Pushing functions...'),
			line('Functions', 'updated (19.0s)'),
			line(
				'AfterPush',
				`fail ${NOTE_DASH} Missing required Convex environment variables: RESEND_API_KEY`,
				'ERROR'
			)
		].join('\n');
		const verdict = productionGate({
			origin: ORIGIN,
			stored: { SITE_URL: ORIGIN, CAPABILITY_PROFILE: 'preview' },
			exit: 1,
			log
		});
		expect(failing(verdict)).toEqual([
			`SITE_URL ${ORIGIN}, CAPABILITY_PROFILE preview`,
			'exit 1, Prepare did not refuse the backend without RESEND_API_KEY, Pushing functions present'
		]);
	});
});

describe('internal reads (A8)', () => {
	const page =
		'<script>__sveltekit.resolve({data:{hasPassword:true,user:{name:"Preview Admin",email:"admin@preview.dev"}}})</script>';

	it('passes a server load that reads through the internal address', () => {
		expect(failing(internalReads({ signedIn: true, page, publicQueries: 0 }))).toEqual([]);
	});

	it('fails a server load that reads through the public address', () => {
		expect(failing(internalReads({ signedIn: true, page, publicQueries: 2 }))).toEqual([
			'2 queries reached the public backend address during the page load'
		]);
	});

	it('fails a server load whose backend read failed', () => {
		const fallback = page.replace('hasPassword:true', 'hasPassword:null');
		expect(failing(internalReads({ signedIn: true, page: fallback, publicQueries: 0 }))).toEqual([
			'settings page holds no server-loaded account'
		]);
	});
});

describe('rollout poll', () => {
	it('sees a handler that fails behind a static file that answers', async () => {
		const server = Bun.serve({
			port: 0,
			fetch: ({ url }) =>
				new Response(null, { status: new URL(url).pathname === '/_app/version.json' ? 200 : 500 })
		});
		const outcomes = async (path?: string) => {
			const { poll } = await whilePolling(server.url.origin, () => Bun.sleep(50), path);
			return [...new Set(poll.samples.map(({ outcome }) => outcome))];
		};
		try {
			expect(await outcomes()).toEqual([200]);
			expect(await outcomes('/.well-known/e2e-config.json')).toEqual([500]);
		} finally {
			await server.stop(true);
		}
	});

	it('stops when the deploy throws', async () => {
		let requests = 0;
		const server = Bun.serve({
			port: 0,
			fetch: () => {
				requests++;
				return Response.json({ version: SHA });
			}
		});
		try {
			const failed = whilePolling(server.url.origin, async () => {
				await Bun.sleep(300);
				throw new Error('docker build exited 1');
			});
			await expect(failed).rejects.toThrow('docker build exited 1');
			const stopped = requests;
			await Bun.sleep(500);
			expect(stopped).toBeGreaterThan(0);
			expect(requests).toBe(stopped);
		} finally {
			await server.stop(true);
		}
	});

	it('records a truncated response and keeps polling', async () => {
		let requests = 0;
		const server = createServer((socket) =>
			socket.once('data', () => {
				if (++requests === 1) {
					socket.write('HTTP/1.1 200 OK\r\nContent-Length: 20\r\nConnection: close\r\n\r\nx');
					setTimeout(() => socket.end(), 30);
				} else socket.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}');
			})
		);
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		try {
			const { port } = server.address() as AddressInfo;
			const { poll } = await whilePolling(`http://127.0.0.1:${port}`, () => Bun.sleep(350));
			const outcomes = poll.samples.map((sample) => sample.outcome);
			expect(outcomes[0]).not.toBe(200);
			expect(outcomes.slice(1)).toContain(200);
		} finally {
			server.close();
		}
	});

	it('keeps polling while the image builds and pushes', async () => {
		const digest = `${REGISTRY}/${PRODUCT.name}-selfhost-external-web@sha256:${'a'.repeat(64)}`;
		const bin = mkdtempSync(path.join(tmpdir(), 'selfhost-docker-'));
		writeFileSync(
			path.join(bin, 'docker'),
			`#!/bin/sh\ncase "$1" in\n  build) sleep 1.5 ;;\n  image) echo '["${digest}"]' ;;\nesac\n`,
			{ mode: 0o755 }
		);
		const server = Bun.serve({ port: 0, fetch: () => Response.json({ version: SHA }) });
		try {
			const { result, poll } = await whilePolling(server.url.origin, () =>
				buildImage({
					stage: externalStage(),
					sha: SHA,
					env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }
				})
			);
			expect(result).toBe(digest);
			expect(poll.samples.length).toBeGreaterThanOrEqual(10);
		} finally {
			await server.stop(true);
			rmSync(bin, { recursive: true, force: true });
		}
	});
});

describe('rehearsal image build', () => {
	it('passes the commit as APP_BUILD_SHA, which labels the runtime image', async () => {
		const digest = `${REGISTRY}/${PRODUCT.name}-selfhost-external-web@sha256:${'a'.repeat(64)}`;
		const bin = mkdtempSync(path.join(tmpdir(), 'selfhost-docker-'));
		const recorded = path.join(bin, 'build-args');
		writeFileSync(
			path.join(bin, 'docker'),
			`#!/bin/sh\ncase "$1" in\n  build) printf '%s\\n' "$@" > '${recorded}' ;;\n  image) echo '["${digest}"]' ;;\nesac\n`,
			{ mode: 0o755 }
		);
		try {
			await buildImage({
				stage: externalStage(),
				sha: SHA,
				env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }
			});
			const args = readFileSync(recorded, 'utf8').split('\n');
			expect(args[args.indexOf(`APP_BUILD_SHA=${SHA}`) - 1]).toBe('--build-arg');
		} finally {
			rmSync(bin, { recursive: true, force: true });
		}
	});
});

describe('shared preview host', () => {
	const held: Holding = {
		task: 'x0b604azd1x6zn1t5e4as06qr',
		backend: BACKEND_ID,
		data: '2026-12-22T08:18:33Z'
	};

	describe('routes (P1)', () => {
		const neighbour = {
			stage: 'preview-1',
			version: SHA,
			instance: `${PRODUCT.name}-preview-1`,
			marker: { status: 404, body: 'Not Found', edgeCache: 'no-store' },
			jwks: '{"keys":[{"kid":"a"}]}'
		};
		const released = {
			stage: 'preview-10',
			version: SHA,
			instance: `${PRODUCT.name}-preview-10`,
			marker: { status: 200, body: MARKER, edgeCache: 'no-store' },
			jwks: '{"keys":[{"kid":"b"}]}'
		};
		const observed = { sha: SHA, marker: MARKER, neighbour, released };

		it('passes 6 hosts that reach their own stage', () => {
			expect(failing(ownRoutes(observed))).toEqual([]);
		});

		it('fails a response that the edge may cache for the next stage on the address', () => {
			const cached = { ...released, marker: { ...released.marker, edgeCache: null } };
			expect(failing(ownRoutes({ ...observed, released: cached }))).toEqual([
				'preview-10 tells the edge cache nothing'
			]);
		});

		it('fails web hosts that all reach the first stage', () => {
			const crossed = { ...released, marker: neighbour.marker };
			expect(failing(ownRoutes({ ...observed, released: crossed }))).toEqual([
				'preview-10 does not serve its marker (404)'
			]);
		});

		it('fails web hosts that all reach the released stage', () => {
			const crossed = { ...neighbour, marker: released.marker };
			expect(failing(ownRoutes({ ...observed, neighbour: crossed }))).toEqual([
				'preview-1 answers 200 for that marker'
			]);
		});

		it('fails API hosts that all reach the first stage', () => {
			const crossed = { ...released, instance: neighbour.instance };
			expect(failing(ownRoutes({ ...observed, released: crossed }))).toEqual([
				`API of preview-10 is instance ${PRODUCT.name}-preview-1`
			]);
		});

		it('fails HTTP actions hosts that reach one stage or none', () => {
			const crossed = { ...released, jwks: neighbour.jwks };
			expect(failing(ownRoutes({ ...observed, released: crossed }))).toEqual([
				'HTTP actions serve the same JWKS on both stages'
			]);
			expect(failing(ownRoutes({ ...observed, released: { ...released, jwks: null } }))).toEqual([
				'no JWKS from preview-10'
			]);
		});
	});

	describe('neighbour of a release (P2)', () => {
		const release = {
			neighbour: 'preview-1',
			exit: 0,
			log: appRelease,
			poll: quiet,
			before: held,
			after: held
		};

		it('passes a release that leaves the neighbour alone', () => {
			expect(failing(undisturbedNeighbour(release))).toEqual([]);
		});

		it('fails a request the neighbour lost to a proxy restart', () => {
			const poll = { samples: [sample('2026-12-22T08:18:40.000Z', 2, 'ConnectionRefused')] };
			expect(failing(undisturbedNeighbour({ ...release, poll }))).toEqual([
				'poll 1 of 1 requests failed (2026-12-22T08:18:40.000Z ConnectionRefused after 2 ms)'
			]);
		});

		it('fails a release that replaces a backend or restarts the neighbour', () => {
			const log = appRelease.replace(line('Backend', 'noop'), line('Backend', 'replace'));
			const after = { ...held, task: 'a1ncq806mzuqiz9zdudyjcpvm' };
			expect(failing(undisturbedNeighbour({ ...release, log, after }))).toEqual([
				`preview-1 task ${held.task} -> ${after.task}`,
				'plan Web update, Backend replace'
			]);
		});
	});

	describe('signed-in live update (P3)', () => {
		const live = { stage: 'preview-1', signedIn: true, updates: 2, error: undefined };

		it('passes a second value after the mutation on both stages', () => {
			expect(failing(signedInUpdate([live, { ...live, stage: 'preview-10' }]))).toEqual([]);
		});

		it('fails a stage that signs in and never opens its subscription', () => {
			const silent = {
				...live,
				stage: 'preview-10',
				updates: 0,
				error: 'no further value within 30 s'
			};
			expect(failing(signedInUpdate([live, silent]))).toEqual([
				'preview-10 subscription got 0 of 2 values: no further value within 30 s'
			]);
		});

		it('fails a subscription that misses the mutation', () => {
			expect(failing(signedInUpdate([{ ...live, updates: 1 }]))).toEqual([
				'preview-1 subscription got 1 of 2 values'
			]);
		});
	});

	describe('cleanup (P4)', () => {
		const running = 'running 5d0e1f2a3b4c 2026-12-22T08:18:20.398512137Z';
		const nothing = { service: [], container: [], volume: [], image: [] };
		const observed = {
			destroyed: [
				{ stage: 'preview-1', exit: 0, left: nothing },
				{ stage: 'preview-10', exit: 0, left: nothing }
			],
			tags: ['saas-starter-preview-10-web:earlier', 'saas-starter-preview-10-web:preview-1'],
			sha: SHA,
			served: SHA,
			before: held,
			after: held,
			proxy: { before: running, after: running, end: running },
			network: 'saas-starter-previews'
		} as const;

		it('passes 2 destroys that leave the host as it was', () => {
			expect(failing(sharedCleanup(observed))).toEqual([]);
		});

		it('fails a last destroy that replaces the proxy', () => {
			const end = 'running 9e8d7c6b5a49 2026-12-22T08:31:02.114203991Z';
			const verdict = sharedCleanup({ ...observed, proxy: { ...observed.proxy, end } });
			expect(failing(verdict)).toEqual([`proxy ${end} after both destroys`]);
		});

		it('fails a destroy that keeps the web service', () => {
			const [first, second] = observed.destroyed;
			const left = { ...nothing, service: ['saas-starter-preview-1-web'] };
			expect(
				failing(sharedCleanup({ ...observed, destroyed: [{ ...first, left }, second] }))
			).toEqual(['destroy of preview-1 exit 0, left service saas-starter-preview-1-web']);
		});

		it('fails a destroy that keeps an image tag', () => {
			const [first, second] = observed.destroyed;
			const left = { ...nothing, image: ['saas-starter-preview-10-web:earlier'] };
			expect(
				failing(sharedCleanup({ ...observed, destroyed: [first, { ...second, left }] }))
			).toEqual(['destroy of preview-10 exit 0, left image saas-starter-preview-10-web:earlier']);
		});

		it('fails a cleanup that never had an earlier image tag to remove', () => {
			const tags = observed.tags.slice(1);
			expect(failing(sharedCleanup({ ...observed, tags }))).toEqual([
				'preview-10 had 1 image tags before its cleanup: saas-starter-preview-10-web:preview-1'
			]);
		});

		it('fails a destroy that takes the neighbour, the proxy or the network with it', () => {
			const verdict = sharedCleanup({
				...observed,
				served: null,
				after: { ...held, backend: '' },
				proxy: { before: running, after: '', end: '' },
				network: ''
			});
			expect(failing(verdict)).toEqual([
				'preview-10 serves version nothing',
				`preview-10 backend ${BACKEND_ID} -> unknown`,
				`proxy ${running} -> absent`,
				'proxy absent after both destroys',
				'shared network absent'
			]);
		});
	});

	describe('handover of an address (P7)', () => {
		const observed = {
			slot: 'slot-1',
			exit: 0,
			before: { instance: `${PRODUCT.name}-preview-1`, signedIn: true },
			after: {
				stage: 'preview-10',
				instance: `${PRODUCT.name}-preview-10`,
				oldSession: false,
				newSession: true
			}
		};

		it('passes a stage that starts with its own database', () => {
			expect(failing(handedOver(observed))).toEqual([]);
		});

		it('fails a stage that opens the database of the stage before it', () => {
			const after = { ...observed.after, oldSession: true };
			expect(failing(handedOver({ ...observed, after }))).toEqual([
				'preview-10 accepts the session of the first stage'
			]);
		});

		it('fails an address that still serves the stage before it, or nothing', () => {
			const { instance } = observed.before;
			expect(failing(handedOver({ ...observed, after: { ...observed.after, instance } }))).toEqual([
				`slot-1 instance ${instance} -> ${instance}`
			]);
			const down = { ...observed.after, instance: null, newSession: false };
			expect(failing(handedOver({ ...observed, exit: 1, after: down }))).toEqual([
				'deploy of preview-10 on slot-1 exit 1',
				`slot-1 instance ${instance} -> unknown`,
				'preview-10 does not read a session of its own'
			]);
		});

		it('fails a comparison without a session on the first stage', () => {
			const before = { ...observed.before, signedIn: false };
			expect(failing(handedOver({ ...observed, before }))).toEqual([
				'first stage did not read its session'
			]);
		});
	});

	describe('release without stored state (P8)', () => {
		const before = {
			backend: BACKEND_ID,
			started: '2026-12-22T08:18:20.398512137Z',
			data: held.data,
			signedIn: true
		};
		const observed = {
			exit: 0,
			probeExit: 0,
			marker: MARKER,
			served: MARKER,
			before,
			after: before
		};

		it('passes a release that keeps the backend, its data and the session', () => {
			expect(failing(releasedWithoutState(observed))).toEqual([]);
		});

		it('fails a release that the engine refuses to adopt', () => {
			expect(
				failing(releasedWithoutState({ ...observed, exit: 1, probeExit: 1, served: null }))
			).toEqual(['exit 1 without state', 'its marker not served (nothing)', 'probe exit 1']);
		});

		it('fails a release that restarts the backend on a new volume', () => {
			const started = '2026-12-22T08:31:02.114203991Z';
			const data = '2026-12-22T08:31:01Z';
			const after = { ...before, started, data, signedIn: false };
			expect(failing(releasedWithoutState({ ...observed, after }))).toEqual([
				`started ${before.started} -> ${started}`,
				`data ${before.data} -> ${data}`,
				'session read before, not read after the release'
			]);
		});
	});

	describe('hosts without a stage (P5)', () => {
		it('passes 503 for an unknown stage and 404 for a foreign domain', () => {
			const verdict = unservedHosts({
				unknown: Array(3).fill({ status: 503, body: '' }),
				webMs: 2_040,
				outsideName: 'unknown',
				failedLookups: { outside: 4, free: 0 },
				stageNames: Array(3).fill({ status: 404, body: '' }),
				foreign: { status: 404, body: '' }
			});
			expect(failing(verdict)).toEqual([]);
		});

		it('fails a proxy that has no route for one host of a pull request stage', () => {
			const verdict = unservedHosts({
				unknown: [503, 404, 503].map((status) => ({ status, body: '' })),
				webMs: 2_040,
				outsideName: 'unknown',
				failedLookups: { outside: 4, free: 0 },
				stageNames: Array(3).fill({ status: 404, body: '' }),
				foreign: { status: 404, body: '' }
			});
			expect(failing(verdict)).toEqual([
				'3 hosts of a stage that does not run answered 503, 404, 503'
			]);
		});

		it('fails a slow catch-all that serves a stage and asks an outside DNS server', () => {
			const served = { status: 200, body: '<html>' };
			expect(
				failing(
					unservedHosts({
						unknown: [served, served, served],
						webMs: 12_230,
						outsideName: '104.20.23.154  example.com',
						failedLookups: { outside: 0, free: 392 },
						stageNames: [served, served, served],
						foreign: served
					})
				)
			).toEqual([
				'3 hosts of a stage that does not run answered 200, 200, 200',
				'web app of a stage that does not run answered after 12230 ms',
				'example.com inside the proxy is 104.20.23.154  example.com',
				'Docker logged 0 failed lookups of example.com and 392 of the stage that does not run',
				'3 hosts with the name of a running stage answered 200, 200, 200',
				'foreign domain answered 200'
			]);
		});
	});

	it('counts the failed lookups of one name in the Docker log', () => {
		const failed = (question: string) =>
			`time="2026-12-28T00:14:36.658750101Z" level=error msg="[resolver] failed to query external DNS server" client-addr="udp:127.0.0.1:50594" dns-server="udp:127.0.0.1:53" error="read udp 127.0.0.1:50594->127.0.0.1:53: read: connection refused" question=";${question}.\\tIN\\t A"`;
		const journal = [
			failed('saas-starter-slot-3-web'),
			failed('tasks.saas-starter-slot-3-web'),
			failed('saas-starter-slot-1-web'),
			failed('example.com'),
			'time="2026-12-28T00:14:37.1Z" level=info msg="ignoring event" container=saas-starter-slot-3-web'
		].join('\n');
		expect(failedLookups(journal, 'saas-starter-slot-3-')).toBe(2);
		expect(failedLookups(journal, 'example.com')).toBe(1);
	});

	describe('host inputs (P6)', () => {
		const WRONG = 'http://wrong.invalid';
		const env = {
			DEPLOY_PREVIEW_ORIGIN: 'http://localhost:8088',
			DEPLOY_ORIGIN: WRONG,
			CONVEX_SELF_HOSTED_URL: WRONG,
			CONVEX_SELF_HOSTED_SITE_URL: WRONG
		};
		const deployed = {
			stage: 'preview-1',
			slot: 'slot-1',
			sha: SHA,
			origins: [
				'http://slot-1.localhost:8088',
				'http://convex-slot-1.localhost:8088',
				'http://convex-site-slot-1.localhost:8088'
			],
			state: '{"AdminKey":{"value":{"__encrypted__":"v1:9f1c"}}}',
			secrets: {
				'the instance secret': 'c'.repeat(64),
				'the admin key': 'saas-starter-preview-1|01ab'
			}
		};

		it('passes a stage that ignores the inputs of other stages', () => {
			expect(failing(hostInputsOnly({ sha: SHA, env, stages: [deployed] }))).toEqual([]);
		});

		it.each([
			['takes DEPLOY_ORIGIN', [WRONG, ...deployed.origins.slice(1)]],
			['swaps its Convex origins', [0, 2, 1].map((index) => deployed.origins[index])]
		])('fails a stage that %s', (_case, origins) => {
			expect(
				failing(hostInputsOnly({ sha: SHA, env, stages: [{ ...deployed, origins }] }))
			).toEqual([
				`preview-1 origins ${origins.join(', ')}, expected ${deployed.origins.join(', ')}`
			]);
		});

		it('fails a stage whose state records no origins', () => {
			const origins = [undefined, undefined, undefined];
			expect(
				failing(hostInputsOnly({ sha: SHA, env, stages: [{ ...deployed, origins }] }))
			).toEqual([`preview-1 origins none, none, none, expected ${deployed.origins.join(', ')}`]);
		});

		it('fails a cloud credential, a missing decoy, a failed deploy and a secret in the state', () => {
			const exposed = { ...deployed, sha: undefined, state: 'c'.repeat(64) };
			expect(
				failing(
					hostInputsOnly({
						sha: SHA,
						env: { ...env, DEPLOY_ORIGIN: '', CONVEX_ACCESS_TOKEN: 'token' },
						stages: [exposed]
					})
				)
			).toEqual([
				'set: CONVEX_ACCESS_TOKEN',
				'unset: DEPLOY_ORIGIN',
				'preview-1 deployed nothing',
				'preview-1 state holds the instance secret'
			]);
		});
	});
});
