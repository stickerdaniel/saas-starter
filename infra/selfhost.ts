import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { REPO_ROOT, WEB_ROOT } from './app.ts';
import { INFRA_ROOT } from './deploy.ts';
import { dockerHost } from './infra-revision.ts';
import { PRODUCT } from './product.ts';
import { isRecord } from './probe.ts';
import { parseLogLine } from './rehearsal.ts';
import {
	entry,
	files,
	KEPT_ROWS,
	plant,
	PLANTED_ROOTS,
	plantedAnswer,
	restore,
	stageState,
	tee,
	type Answer
} from './sequence.ts';
import { resolveStage, type Stage } from './stage.ts';
import { serviceName } from './targets/docker.ts';

export const STAGE = 'selfhost-web';
export const BYSTANDER = 'selfhost-bystander';
const BYSTANDER_IMAGE =
	'node:26-bookworm-slim@sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c';
const POLL_INTERVAL_MS = 100;
const REQUEST_TIMEOUT_MS = 10_000;
const MARKER_PATH = '/selfhost-marker.txt';
const MARKER_FILE = path.join(WEB_ROOT, 'static', MARKER_PATH);
const HOOK_FILE = path.join(WEB_ROOT, 'src', 'hooks.server.ts');
const CANARY_NAMES = ['AUTH_E2E_TEST_SECRET', 'SENTRY_AUTH_TOKEN'] as const;
const FAILED = /^fail\b/;
const STARTED = /^(creating|updating)\b/;
const REPLACED = /^(creating replacement|replacing|replaced|deleting|deleted|creating|created)\b/;
const UPDATE_FAILED =
	/DockerServiceUpdateFailed|Update of service "[^"]+" ended in rollback_completed/;

export interface Verdict {
	readonly id: 'V1' | 'V2' | 'V3' | 'V4' | 'V5' | 'V6';
	readonly name: string;
	readonly parts: ReadonlyArray<readonly [passed: boolean, observed: string]>;
}

export const passed = (verdict: Verdict) => verdict.parts.every(([ok]) => ok);

export interface Poll {
	readonly requests: number;
	readonly failures: readonly string[];
}

export interface Task {
	readonly id: string;
	readonly state: string;
	readonly at: string;
}

const pollPart = (poll: Poll) =>
	[
		poll.requests > 0 && poll.failures.length === 0,
		`poll ${poll.failures.length} of ${poll.requests} requests failed${poll.failures.length > 0 ? ` (${poll.failures.slice(0, 3).join(', ')})` : ''}`
	] as const;

const lines = (log: string) => log.split('\n').flatMap((raw) => parseLogLine(raw) ?? []);

export const nanos = (timestamp: string) => {
	const match = /^(.+?)(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/.exec(timestamp);
	if (!match) throw new Error(`${timestamp} is no RFC 3339 time.`);
	const [, seconds, fraction = '', zone] = match;
	return (
		BigInt(Date.parse(`${seconds}${zone}`)) * 1_000_000n +
		BigInt(fraction.padEnd(9, '0').slice(0, 9))
	);
};

export function firstRelease(observed: {
	readonly sha: string;
	readonly served: string | null;
	readonly query: Answer | { readonly kind: 'value'; readonly value: unknown };
}): Verdict {
	const usable =
		observed.query.kind === 'value' &&
		isRecord(observed.query.value) &&
		'billing' in observed.query.value &&
		'ai' in observed.query.value;
	return {
		id: 'V1',
		name: 'The first release serves the head through the proxy, and its backend answers',
		parts: [
			[observed.served === observed.sha, `version.json serves ${observed.served ?? 'nothing'}`],
			[
				usable,
				`capabilities:getUsability ${observed.query.kind === 'value' ? 'answered' : observed.query.kind === 'not served' ? observed.query.detail : 'gave no answer'}`
			]
		]
	};
}

export function rollout(observed: {
	readonly marker: string;
	readonly served: string | null;
	readonly log: string;
	readonly tasks: { readonly started: Task; readonly stopped: Task } | undefined;
	readonly poll: Poll;
	readonly probeExit: number;
	readonly updateState: string | undefined;
}): Verdict {
	const web = lines(observed.log).filter((line) => line.fqn === 'Web');
	const updated = web.some((line) => line.text.startsWith('updat'));
	const replaced = web.filter((line) => REPLACED.test(line.text)).map((line) => line.text);
	const { tasks } = observed;
	return {
		id: 'V2',
		name: 'A second release rolls out start-first without a failed request',
		parts: [
			[
				observed.served === observed.marker,
				`marker ${observed.served === observed.marker ? 'served' : `not served (${observed.served ?? 'nothing'})`}`
			],
			[
				updated && replaced.length === 0,
				`Web ${updated ? 'updated' : 'not updated'}${replaced.length > 0 ? `, ${replaced.join(', ')}` : ''}`
			],
			[
				tasks !== undefined &&
					tasks.started.state === 'running' &&
					nanos(tasks.started.at) < nanos(tasks.stopped.at),
				tasks === undefined
					? 'no new task'
					: `new task ${tasks.started.state} at ${tasks.started.at}, old task ${tasks.stopped.state} at ${tasks.stopped.at}`
			],
			pollPart(observed.poll),
			[observed.probeExit === 0, `probe exit ${observed.probeExit}`],
			[observed.updateState === 'completed', `update status ${observed.updateState ?? 'absent'}`]
		]
	};
}

export interface Reading {
	readonly rows: Readonly<Record<(typeof KEPT_ROWS)[number], string | undefined>>;
	readonly image: string | undefined;
	readonly served: string | null;
}

export function failedBuild(observed: {
	readonly marker: string;
	readonly exit: number;
	readonly log: string;
	readonly before: Reading;
	readonly after: Reading;
	readonly answer: Answer;
}): Verdict {
	const { before, after } = observed;
	const parsed = lines(observed.log);
	const has = (fqn: string, test: (text: string) => boolean) =>
		parsed.some((line) => line.fqn === fqn && test(line.text));
	const buildFailed =
		observed.log.includes(observed.marker) && has('WebImage', (text) => FAILED.test(text));
	const pushed = has('Functions', (text) => text.startsWith('Pushing functions'));
	const afterPush = has('AfterPush', (text) => STARTED.test(text));
	const changed = KEPT_ROWS.filter(
		(row) => before.rows[row] === undefined || before.rows[row] !== after.rows[row]
	);
	return {
		id: 'V3',
		name: 'A failed image build stops the release before the function push',
		parts: [
			[observed.exit !== 0, `exit ${observed.exit}`],
			[
				buildFailed && !pushed && !afterPush,
				`WebImage ${buildFailed ? 'failed on the planted postbuild' : 'did not fail on the planted postbuild'}, Pushing functions ${pushed ? 'present' : 'absent'}, AfterPush ${afterPush ? 'started' : 'not started'}`
			],
			[
				changed.length === 0,
				changed.length === 0 ? 'state rows unchanged' : `${changed.join(', ')} changed`
			],
			[
				before.image !== undefined &&
					before.served !== null &&
					before.image === after.image &&
					before.served === after.served,
				`image ${before.image ?? 'unknown'} -> ${after.image ?? 'unknown'}, serves ${before.served ?? 'nothing'} -> ${after.served ?? 'nothing'}`
			],
			[
				observed.answer.kind === 'not served',
				`planted function ${observed.answer.kind === 'not served' ? observed.answer.detail : observed.answer.kind}`
			]
		]
	};
}

export function crashedRollout(observed: {
	readonly exit: number;
	readonly log: string;
	readonly served: string | null;
	readonly marker: string;
	readonly poll: Poll;
}): Verdict {
	return {
		id: 'V4',
		name: 'A release whose server fails at start rolls back',
		parts: [
			[
				observed.exit !== 0 && UPDATE_FAILED.test(observed.log),
				`exit ${observed.exit}, ${UPDATE_FAILED.test(observed.log) ? 'service update failed' : 'no failed service update'}`
			],
			[
				observed.served === observed.marker,
				`previous marker ${observed.served === observed.marker ? 'served' : `not served (${observed.served ?? 'nothing'})`}`
			],
			pollPart(observed.poll)
		]
	};
}

export function exposure(observed: {
	readonly canaries: Readonly<Record<string, string>>;
	readonly places: Readonly<Record<string, string>>;
}): Verdict {
	const found = Object.entries(observed.places).flatMap(([place, text]) =>
		Object.entries(observed.canaries)
			.filter(([, value]) => text.includes(value))
			.map(([name]) => `${name} in ${place}`)
	);
	const empty = Object.entries(observed.places)
		.filter(([, text]) => text.trim() === '')
		.map(([place]) => place);
	return {
		id: 'V5',
		name: 'No secret reaches the Docker CLI arguments, the logs, the image or the state',
		parts: [
			[
				empty.length === 0,
				empty.length === 0 ? 'every place recorded' : `nothing recorded: ${empty.join(', ')}`
			],
			[
				found.length === 0,
				found.length === 0 ? `none in ${Object.keys(observed.places).join(', ')}` : found.join(', ')
			]
		]
	};
}

export function cleanup(observed: {
	readonly left: Readonly<Record<string, readonly string[]>>;
	readonly bystander: string;
}): Verdict {
	const left = Object.entries(observed.left).flatMap(([kind, names]) =>
		names.map((name) => `${kind} ${name}`)
	);
	return {
		id: 'V6',
		name: 'Destroy removes the stage and nothing else',
		parts: [
			[left.length === 0, left.length === 0 ? 'nothing left' : `left ${left.join(', ')}`],
			[observed.bystander === 'running', `bystander ${observed.bystander}`]
		]
	};
}

function summary(title: string, verdicts: readonly Verdict[]): string {
	return [
		`## ${title}`,
		'',
		'| Verdict | Result | Observed |',
		'| --- | --- | --- |',
		...verdicts.map(
			(verdict) =>
				`| ${verdict.id} ${verdict.name} | ${passed(verdict) ? 'PASS' : 'FAIL'} | ${verdict.parts
					.map(([ok, text]) => `${ok ? '' : 'FAIL: '}${text}`)
					.join('; ')
					.replaceAll('|', '\\|')} |`
		),
		''
	].join('\n');
}

const failure = (id: Verdict['id'], error: unknown): Verdict => ({
	id,
	name: 'Rehearsal step',
	parts: [[false, error instanceof Error ? error.message : String(error)]]
});

const docker = (stage: Stage, args: readonly string[]) =>
	stage.web.kind === 'docker'
		? execFileSync('docker', ['-H', dockerHost(stage.web.endpoint), ...args], {
				encoding: 'utf8'
			}).trim()
		: '';

const words = (text: string) => text.split('\n').filter(Boolean);

async function fetchText(url: string): Promise<string | null> {
	try {
		const response = await fetch(url, {
			headers: { 'cache-control': 'no-cache' },
			redirect: 'manual',
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
		});
		return response.ok ? (await response.text()).trim() : null;
	} catch {
		return null;
	}
}

async function servedVersion(stage: Stage): Promise<string | null> {
	const body = await fetchText(new URL('/_app/version.json', stage.origin).href);
	try {
		const version: unknown = body === null ? undefined : JSON.parse(body);
		return isRecord(version) && typeof version.version === 'string' ? version.version : null;
	} catch {
		return null;
	}
}

function poll(stage: Stage) {
	const url = new URL('/_app/version.json', stage.origin).href;
	const failures: string[] = [];
	let requests = 0;
	let running = true;
	const loop = (async () => {
		while (running) {
			const started = Date.now();
			requests++;
			try {
				const response = await fetch(url, {
					headers: { 'cache-control': 'no-cache' },
					redirect: 'manual',
					keepalive: false,
					signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
				});
				await response.arrayBuffer();
				if (!response.ok) failures.push(`${new Date().toISOString()} ${response.status}`);
			} catch (error) {
				failures.push(
					`${new Date().toISOString()} ${error instanceof Error ? error.name : 'error'}`
				);
			}
			await Bun.sleep(Math.max(0, POLL_INTERVAL_MS - (Date.now() - started)));
		}
	})();
	return async (): Promise<Poll> => {
		running = false;
		await loop;
		return { requests, failures };
	};
}

const service = (stage: Stage) => serviceName(stage, PRODUCT);

const serviceField = (stage: Stage, template: string) =>
	docker(stage, ['service', 'inspect', '--format', template, service(stage)]);

const runningTask = (stage: Stage) =>
	words(
		docker(stage, ['service', 'ps', '--filter', 'desired-state=running', '--quiet', service(stage)])
	)[0];

function task(stage: Stage, id: string): Task {
	const [state = '', at = ''] = docker(stage, [
		'inspect',
		'--type',
		'task',
		'--format',
		'{{.Status.State}} {{json .Status.Timestamp}}',
		id
	]).split(' ');
	return { id, state, at: JSON.parse(at) as string };
}

interface Deploy {
	readonly exit: number;
	readonly log: string;
}

interface Run {
	readonly stage: Stage;
	readonly env: NodeJS.ProcessEnv;
	readonly logs: string[];
}

async function deploy(run: Run, change: () => () => void): Promise<Deploy> {
	const undo = change();
	try {
		const child = Bun.spawn(
			[process.execPath, path.join(INFRA_ROOT, 'deploy.ts'), '--stage', run.stage.name],
			{ cwd: REPO_ROOT, env: run.env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' }
		);
		const [stdout, stderr, exit] = await Promise.all([
			tee(child.stdout, process.stdout),
			tee(child.stderr, process.stderr),
			child.exited
		]);
		const log = `${stdout}\n${stderr}`;
		run.logs.push(log);
		return { exit, log };
	} finally {
		undo();
	}
}

const writeMarker = (marker: string) => () => {
	writeFileSync(MARKER_FILE, `${marker}\n`);
	return () => rmSync(MARKER_FILE, { force: true });
};

const crashAtStart = (marker: string) => () => {
	const undoMarker = writeMarker(marker)();
	const hook = readFileSync(HOOK_FILE);
	writeFileSync(HOOK_FILE, `${hook}\nif (!building) throw new Error('${marker}');\n`);
	return () => {
		writeFileSync(HOOK_FILE, hook);
		undoMarker();
	};
};

const plantFailedBuild = (marker: string) => () => {
	const saved = files(PLANTED_ROOTS);
	plant(marker);
	return () => restore(saved);
};

async function read(run: Run): Promise<Reading & { readonly convexUrl: unknown }> {
	const state = await stageState(run.env, STAGE);
	const backend = entry(state, 'Backend', STAGE);
	const row = (fqn: (typeof KEPT_ROWS)[number]) => {
		const value = entry(state, fqn, STAGE);
		return value === undefined ? undefined : JSON.stringify(value);
	};
	return {
		rows: { Functions: row('Functions'), AfterPush: row('AfterPush'), Web: row('Web') },
		image: serviceField(run.stage, '{{.Spec.TaskTemplate.ContainerSpec.Image}}') || undefined,
		served: await servedVersion(run.stage),
		convexUrl: isRecord(backend) && isRecord(backend.attr) ? backend.attr.url : undefined
	};
}

async function query(convexUrl: unknown): Promise<Parameters<typeof firstRelease>[0]['query']> {
	if (typeof convexUrl !== 'string' || !convexUrl.startsWith('https://'))
		return { kind: 'no answer' };
	try {
		const response = await fetch(new URL('/api/query', convexUrl).href, {
			method: 'POST',
			redirect: 'error',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				path: 'capabilities:getUsability',
				format: 'convex_encoded_json',
				args: [{}]
			}),
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
		});
		const body: unknown = await response.json();
		return isRecord(body) && body.status === 'success'
			? { kind: 'value', value: body.value }
			: { kind: 'not served', detail: `answered ${response.status}` };
	} catch {
		return { kind: 'no answer' };
	}
}

function recordedDocker(dir: string) {
	const log = path.join(dir, 'docker-args.log');
	const bin = path.join(dir, 'docker');
	const real = Bun.which('docker');
	if (!real) throw new Error('docker is not on PATH.');
	writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${real}' "$@"\n`, {
		mode: 0o755
	});
	writeFileSync(log, '');
	return { bin, args: () => readFileSync(log, 'utf8') };
}

async function rehearse(stage: Stage, sha: string): Promise<Verdict[]> {
	const dir = mkdtempSync(path.join(tmpdir(), 'selfhost-'));
	try {
		docker(stage, ['run', '--detach', '--name', BYSTANDER, BYSTANDER_IMAGE, 'sleep', 'infinity']);
		const recorded = recordedDocker(dir);
		const canaries = Object.fromEntries(
			CANARY_NAMES.map((name) => [name, `canary-${randomUUID()}`])
		);
		const run: Run = {
			stage,
			env: { ...process.env, ...canaries, DOCKER_BIN: recorded.bin },
			logs: []
		};
		const verdicts: Verdict[] = [];
		const step = async (id: Verdict['id'], body: () => Promise<Verdict>) => {
			verdicts.push(await body().catch((error: unknown) => failure(id, error)));
		};

		await step('V1', async () => {
			const first = await read(run);
			return firstRelease({ sha, served: first.served, query: await query(first.convexUrl) });
		});

		await step('V3', async () => {
			const before = await read(run);
			const marker = `selfhost-${randomUUID()}`;
			const attempt = await deploy(run, plantFailedBuild(marker));
			const after = await read(run);
			return failedBuild({
				marker,
				...attempt,
				before,
				after,
				answer: await plantedAnswer(before.convexUrl, marker)
			});
		});

		const marker = `selfhost-${randomUUID()}`;
		await step('V2', async () => {
			const old = runningTask(stage);
			const stop = poll(stage);
			const attempt = await deploy(run, writeMarker(marker));
			const polled = await stop();
			const current = runningTask(stage);
			const probe = Bun.spawnSync(
				[process.execPath, path.join(INFRA_ROOT, 'probe.ts'), '--stage', stage.name, '--sha', sha],
				{ cwd: REPO_ROOT, env: run.env, stdout: 'inherit', stderr: 'inherit' }
			);
			return rollout({
				marker,
				served: await fetchText(new URL(MARKER_PATH, stage.origin).href),
				log: attempt.log,
				tasks:
					old && current && old !== current
						? { started: task(stage, current), stopped: task(stage, old) }
						: undefined,
				poll: polled,
				probeExit: probe.exitCode,
				updateState:
					serviceField(stage, '{{if .UpdateStatus}}{{.UpdateStatus.State}}{{end}}') || undefined
			});
		});

		await step('V4', async () => {
			const stop = poll(stage);
			const attempt = await deploy(run, crashAtStart(`selfhost-${randomUUID()}`));
			const polled = await stop();
			return crashedRollout({
				...attempt,
				marker,
				served: await fetchText(new URL(MARKER_PATH, stage.origin).href),
				poll: polled
			});
		});

		await step('V5', async () => {
			const image = serviceField(stage, '{{.Spec.TaskTemplate.ContainerSpec.Image}}');
			return exposure({
				canaries,
				places: {
					'Docker CLI arguments': recorded.args(),
					'deploy logs': run.logs.join('\n'),
					'image history': docker(stage, [
						'history',
						'--no-trunc',
						'--format',
						'{{.CreatedBy}}',
						image
					]),
					'stack state': JSON.stringify(await stageState(process.env, STAGE))
				}
			});
		});
		return verdicts.sort((a, b) => a.id.localeCompare(b.id));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function leftovers(stage: Stage): Verdict {
	const prefix = `${PRODUCT.name}-${stage.name}`;
	const list = (args: readonly string[]) =>
		words(docker(stage, [...args, '--filter', `name=${prefix}`]));
	const bystander = (() => {
		try {
			return docker(stage, ['inspect', '--format', '{{.State.Status}}', BYSTANDER]);
		} catch {
			return 'absent';
		}
	})();
	if (bystander !== 'absent') docker(stage, ['rm', '--force', BYSTANDER]);
	return cleanup({
		left: {
			service: list(['service', 'ls', '--format', '{{.Name}}']),
			container: list(['ps', '--all', '--format', '{{.Names}}']),
			network: list(['network', 'ls', '--format', '{{.Name}}']),
			volume: list(['volume', 'ls', '--format', '{{.Name}}'])
		},
		bystander
	});
}

function report(title: string, verdicts: readonly Verdict[]): number {
	for (const verdict of verdicts)
		console.log(
			`${passed(verdict) ? 'PASS' : 'FAIL'}  ${verdict.id} ${verdict.name}: ${verdict.parts.map(([, text]) => text).join('; ')}`
		);
	if (process.env.GITHUB_STEP_SUMMARY)
		appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary(title, verdicts)}\n`);
	return verdicts.every(passed) ? 0 : 1;
}

async function main(argv: readonly string[]): Promise<number> {
	const { values, positionals } = parseArgs({
		args: [...argv],
		options: { stage: { type: 'string', default: STAGE }, sha: { type: 'string' } },
		allowPositionals: true,
		strict: true
	});
	if (values.stage !== STAGE)
		throw new Error(`The rehearsal plants faults on stage ${STAGE} only.`);
	const stage = resolveStage(STAGE, process.env, (_kind, platformUrl) => platformUrl);
	if (stage.web.kind !== 'docker') throw new Error(`Stage ${STAGE} has no Docker web target.`);
	const [command = 'rehearse'] = positionals;
	if (command === 'cleanup') return report('Self-hosted web cleanup', [leftovers(stage)]);
	if (command !== 'rehearse') throw new Error(`Unknown command ${command}.`);
	if (!values.sha) throw new Error('--sha is required.');
	return report('Self-hosted web rehearsal', await rehearse(stage, values.sha));
}

if (import.meta.main) {
	process.exitCode = await main(process.argv.slice(2)).catch((error: unknown) => {
		console.log(`FAIL  ${error instanceof Error ? error.message : String(error)}`);
		return 1;
	});
}
