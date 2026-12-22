import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { dockerLive, Service, ServiceProvider, type ServiceProps } from '@alchemy.run/docker';
import { NodeServices } from '@effect/platform-node';
import { AlchemyContext } from 'alchemy/AlchemyContext';
import { noopSession } from 'alchemy/Report';
import { Stack } from 'alchemy/Stack';
import { Stage } from 'alchemy/Stage';
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as TestClock from 'effect/testing/TestClock';
import { removeTempDirs, tempDir } from './temp-dirs.ts';

const ID = '0bbns0q6rfe9avx10i0myvbhb';
const NAME = 'saas-starter-selfhost-web';

const STUCK_TASKS = [
	'nwnw2ybast2f9ztoq31p4bjck Running/Preparing 9 minutes ago ',
	'haz0iowtdlgog2ou12uinyb3p Running/Running 10 minutes ago '
];

const SWARM = {
	updating: {
		State: 'updating',
		StartedAt: '2026-12-22T14:35:08.624727117Z',
		Message: 'update in progress'
	},
	completed: {
		State: 'completed',
		StartedAt: '2026-12-22T14:36:20.691657764Z',
		CompletedAt: '2026-12-22T14:36:29.900212242Z',
		Message: 'update completed'
	},
	paused: {
		State: 'paused',
		StartedAt: '2026-12-22T14:37:07.125762654Z',
		Message: 'update paused due to failure or early termination of task meqmnvhzsg6gejfb0uqk6zd4h'
	},
	rollingBack: {
		State: 'rollback_started',
		StartedAt: '2026-12-22T14:37:53.265092609Z',
		Message:
			'update rolled back due to failure or early termination of task wggaqep41mfqx5ldxqratcojt'
	},
	rolledBack: {
		State: 'rollback_completed',
		StartedAt: '2026-12-22T14:37:53.265092609Z',
		CompletedAt: '2026-12-22T14:38:28.434139998Z',
		Message: 'rollback completed'
	}
} as const;

type Status =
	{ readonly State: string; readonly StartedAt: string; readonly Message: string } | undefined;

interface Engine {
	readonly cli: 'returns' | 'hangs' | 'ignores SIGTERM';
	readonly before?: Status | 'absent' | 'no answer';
	readonly after: readonly [Status, ...Status[]] | 'absent' | 'no answer' | 'error';
}

const WEB = {
	name: NAME,
	image: 'saas-starter-selfhost-web:preview-1',
	healthcheck: {
		cmd: ['CMD', 'true'],
		interval: '2s',
		timeout: '2s',
		retries: 5,
		startPeriod: '1m'
	},
	updateConfig: { order: 'start-first', failureAction: 'rollback', monitor: '20s' },
	rollbackConfig: { order: 'start-first' },
	stopGracePeriod: '10s'
} satisfies ServiceProps;

const PULL_SECONDS = 300;
const TASK_SECONDS = 60 + 5 * (2 + 2) + 10;
const LIMIT_SECONDS = PULL_SECONDS + TASK_SECONDS + 20 + (TASK_SECONDS + 5) + 20;

const inspected = (status: Status) => ({
	ID,
	CreatedAt: '2026-12-22T14:34:45.181220197Z',
	UpdatedAt: '2026-12-22T14:35:08.624748758Z',
	Spec: {
		Name: NAME,
		Labels: {},
		TaskTemplate: { ContainerSpec: { Image: WEB.image, Init: true } },
		Mode: { Replicated: { Replicas: 1 } },
		EndpointSpec: { Mode: 'dnsrr' }
	},
	UpdateStatus: status
});

async function swarmEngine({ cli, before, after }: Engine) {
	const dir = await tempDir('docker-rollout-');
	const bin = path.join(dir, 'docker');
	const rollout = path.join(dir, 'rollout');
	const inspects = path.join(dir, 'inspects');
	const command = path.join(dir, 'command');
	const missing = (state: Engine['before'] | Engine['after']) => state === 'absent';
	await fs.writeFile(
		bin,
		`#!${process.execPath}
const fs = require('fs');
const [object, verb] = process.argv.slice(2);
const started = fs.existsSync(${JSON.stringify(rollout)});
const wait = () => setTimeout(() => {}, 120_000);
if (object !== 'service') process.exit(1);
if (verb === 'create' || verb === 'update') {
	fs.writeFileSync(${JSON.stringify(command)}, process.argv.slice(2).join(' '));
	fs.writeFileSync(${JSON.stringify(rollout)}, String(process.pid));
	${cli === 'ignores SIGTERM' ? "process.on('SIGTERM', () => {});" : ''}
	${cli === 'returns' ? '' : 'wait();'}
} else if (started && ${after === 'no answer'}) {
	wait();
} else if (verb === 'inspect' && started && ${after === 'error'}) {
	console.error('Error response from daemon: rpc error: code = Unknown desc = The swarm does not have a leader.');
	process.exit(1);
} else if (verb === 'ps') {
	console.log(${JSON.stringify(STUCK_TASKS.join('\n'))});
} else if (verb === 'inspect' && !started && ${before === 'no answer'}) {
	fs.writeFileSync(${JSON.stringify(rollout)}, String(process.pid));
	wait();
} else if (verb === 'inspect' && (started ? ${missing(after)} : ${missing(before)})) {
	console.error('Error response from daemon: service ${NAME} not found');
	process.exit(1);
} else if (verb === 'inspect') {
	const states = started
		? ${JSON.stringify(typeof after === 'string' ? [] : after.map(inspected))}
		: [${JSON.stringify(inspected(typeof before === 'string' ? undefined : before))}];
	const seen = started && fs.existsSync(${JSON.stringify(inspects)}) ? fs.statSync(${JSON.stringify(inspects)}).size : 0;
	if (started) fs.appendFileSync(${JSON.stringify(inspects)}, '.');
	console.log(JSON.stringify([states[Math.min(seen, states.length - 1)]]));
}
`,
		{ mode: 0o755 }
	);
	return { dir, bin, rollout, command };
}

const recorded: Service['Attributes'] = {
	id: ID,
	name: NAME,
	image: WEB.image,
	replicas: 1,
	networks: [],
	ports: [],
	labels: {},
	endpointMode: 'vip',
	createdAt: 0,
	updatedAt: 0
};

async function release(engine: Engine) {
	const update = engine.before !== 'absent';
	const { dir, bin, rollout, command } = await swarmEngine(engine);
	const running = Effect.promise(async () => {
		while (!(await fs.exists(rollout))) await Bun.sleep(5);
	});
	const deploy = Effect.gen(function* () {
		const provider = yield* Service.Provider;
		const fiber = yield* Effect.forkChild(
			provider.reconcile({
				id: 'Web',
				fqn: 'Web',
				instanceId: 'i1',
				news: WEB,
				olds: update ? { ...WEB, image: 'saas-starter-selfhost-web:preview-0' } : undefined,
				output: update ? recorded : undefined,
				session: noopSession,
				bindings: []
			})
		);
		yield* running;
		const pass = (seconds: number) =>
			TestClock.adjust(`${seconds} seconds`).pipe(
				Effect.andThen(Effect.promise(() => Bun.sleep(100)))
			);
		if (engine.cli !== 'returns') yield* pass(LIMIT_SECONDS - 1);
		const waited = fiber.pollUnsafe() === undefined;
		for (let step = 0; step < LIMIT_SECONDS && fiber.pollUnsafe() === undefined; step += 1)
			yield* pass(1);
		const exit = yield* Fiber.await(fiber);
		return { waited, exit };
	});
	const { waited, exit } = await Effect.runPromise(
		deploy.pipe(
			Effect.provide(
				ServiceProvider().pipe(
					Layer.provideMerge(
						Layer.mergeAll(
							Layer.succeed(Stack, {
								name: 'web',
								stage: 'test',
								resources: {},
								bindings: {},
								actions: {}
							}),
							Layer.succeed(Stage, 'test'),
							Layer.succeed(AlchemyContext, { dotAlchemy: dir, dev: false, adopt: false })
						).pipe(
							Layer.provideMerge(dockerLive({ bin })),
							Layer.provideMerge(NodeServices.layer),
							Layer.provideMerge(TestClock.layer())
						)
					)
				)
			)
		)
	);
	const pid = Number(await fs.readFile(rollout, 'utf8'));
	return {
		waited,
		cliRuns: spawnedProcessRuns(pid),
		verdict: Exit.isSuccess(exit) ? 'released' : String(Cause.squash(exit.cause)),
		command: (await fs.exists(command)) ? await fs.readFile(command, 'utf8') : undefined
	};
}

function spawnedProcessRuns(pid: number) {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

setDefaultTimeout(60_000);
afterAll(removeTempDirs);

describe('Docker service rollout', () => {
	it('fails a rollout Swarm never settles once its settings allow no more time', async () => {
		const { waited, verdict, cliRuns } = await release({ cli: 'hangs', after: [SWARM.updating] });
		expect(waited).toBe(true);
		expect(verdict).toContain(`gave no result within ${LIMIT_SECONDS}s`);
		expect(verdict).toContain('updating (update in progress)');
		for (const task of STUCK_TASKS) expect(verdict).toContain(task.trim());
		expect(cliRuns).toBe(false);
	});

	it.each([
		[SWARM.completed, 'released'],
		[SWARM.rolledBack, 'ended in rollback_completed: rollback completed'],
		[SWARM.paused, 'ended in paused: update paused due to failure']
	])('reports $State when the CLI misses the end of the rollout', async (status, verdict) => {
		const settled = await release({ cli: 'hangs', after: [status] });
		expect(settled.waited).toBe(true);
		expect(settled.verdict).toContain(verdict);
		expect(settled.cliRuns).toBe(false);
	});

	it('waits for a rollback that outlasts the CLI', async () => {
		const { verdict } = await release({
			cli: 'returns',
			after: [SWARM.rollingBack, SWARM.rollingBack, SWARM.rolledBack]
		});
		expect(verdict).toContain('ended in rollback_completed: rollback completed');
	});

	it('kills a CLI that ignores the stop signal', async () => {
		const { verdict, cliRuns } = await release({
			cli: 'ignores SIGTERM',
			after: [SWARM.updating]
		});
		expect(verdict).toContain('gave no result');
		expect(cliRuns).toBe(false);
	});

	it('takes no result from an earlier update', async () => {
		const { verdict } = await release({
			cli: 'hangs',
			before: SWARM.completed,
			after: [SWARM.completed]
		});
		expect(verdict).toContain('Swarm reports: no update started');
	});

	it('fails when the engine stops answering', async () => {
		const { verdict } = await release({ cli: 'hangs', after: 'no answer' });
		expect(verdict).toContain('Swarm reports: no answer. Tasks: unavailable');
	});

	it('fails a first release whose tasks never run', async () => {
		const { waited, verdict } = await release({
			cli: 'hangs',
			before: 'absent',
			after: [undefined]
		});
		expect(waited).toBe(true);
		expect(verdict).toContain(
			`gave no result within ${LIMIT_SECONDS}s. Swarm reports: no update status`
		);
		for (const task of STUCK_TASKS) expect(verdict).toContain(task.trim());
	});

	it('fails a first release whose service never appears', async () => {
		const { verdict } = await release({ cli: 'hangs', before: 'absent', after: 'absent' });
		expect(verdict).toContain(
			`gave no result within ${LIMIT_SECONDS}s. Swarm reports: no such service`
		);
	});

	it('replaces the stuck task of an unfinished rollout and reports its state', async () => {
		const { verdict, command } = await release({
			cli: 'hangs',
			before: SWARM.updating,
			after: [SWARM.updating]
		});
		expect(command).toContain(' --force ');
		expect(verdict).toContain('Swarm reports: updating (update in progress)');
	});

	it('takes no result from an earlier rollout that ends while the CLI waits', async () => {
		const { verdict } = await release({
			cli: 'hangs',
			before: SWARM.updating,
			after: [{ ...SWARM.completed, StartedAt: SWARM.updating.StartedAt }]
		});
		expect(verdict).toContain('Swarm reports: no update started');
	});

	it('names the tasks when the engine refuses to describe the service', async () => {
		const { verdict } = await release({ cli: 'hangs', after: 'error' });
		expect(verdict).toContain('Swarm reports: no answer');
		for (const task of STUCK_TASKS) expect(verdict).toContain(task.trim());
	});

	it('leaves the tasks of a settled service to Swarm', async () => {
		const { verdict, command } = await release({
			cli: 'returns',
			before: SWARM.completed,
			after: [SWARM.completed]
		});
		expect(verdict).toBe('released');
		expect(command).not.toContain(' --force ');
	});

	it('fails when the engine does not answer before the rollout', async () => {
		const { verdict, command, cliRuns } = await release({
			cli: 'hangs',
			before: 'no answer',
			after: 'no answer'
		});
		expect(verdict).toContain(`Docker did not describe service "${ID}" within 30s`);
		expect(command).toBeUndefined();
		expect(cliRuns).toBe(false);
	});
});
