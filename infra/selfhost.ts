import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { ConvexClient } from 'convex/browser';
import { makeFunctionReference } from 'convex/server';
import * as Redacted from 'effect/Redacted';
import { BACKEND_ROOT, REPO_ROOT, WEB_ROOT } from './app.ts';
import { dockerHost } from './infra-revision.ts';
import { required } from './inputs.ts';
import { PRODUCT, STACK_NAME } from './product.ts';
import { isRecord } from './probe.ts';
import { alchemyState, INFRA_ROOT, stageState } from './alchemy-cli.ts';
import { parseLogLine } from './alchemy-log.ts';
import {
	MIGRATION_GATE,
	PLANTED_FAILURE,
	plantFailure,
	START_NOT_RUNNING
} from './planted-migration.ts';
import {
	backendOrigin,
	entry,
	files,
	KEPT_ROWS,
	plant,
	plantFunction,
	PLANTED_ROOTS,
	plantedAnswer,
	restore,
	tee,
	type Answer
} from './sequence.ts';
import {
	managedBackend,
	previewHost,
	resolveStage,
	SHARED_REHEARSALS,
	type ManagedBackend,
	type Stage
} from './stage.ts';
import { backendName, imageBuildEnv, IMAGE_BUILD_OPTIONS, serviceName } from './targets/docker.ts';
import { otherRevision, PULL_FAILED, refusal, REVISION_LABEL } from './web-image.ts';

export const SHAPES = {
	'selfhost-web': 'mixed',
	selfhost: 'managed',
	'selfhost-external': 'external'
} as const;

type StageName = keyof typeof SHAPES;
type Shape = (typeof SHAPES)[StageName];

export const BYSTANDER = 'selfhost-bystander';
export const REGISTRY = '127.0.0.1:5000';
const BYSTANDER_IMAGE =
	'node:26-bookworm-slim@sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c';
const POLL_INTERVAL_MS = 100;
const REQUEST_TIMEOUT_MS = 10_000;
const LIVE_UPDATE_MS = 30_000;
const FREE_SLOT = 'slot-3';
const VERSION_PATH = '/_app/version.json';
const HANDLER_PATH = '/.well-known/e2e-config.json';
const BACKEND_VERSION_PATH = '/version';
const MARKER_PATH = '/selfhost-marker.txt';
const DOCKERFILE = path.join(REPO_ROOT, 'docker/node.Dockerfile');
const SERVER_PRELOAD_ANCHOR = 'COPY docker/exit-status.mjs ./exit-status.mjs\n';
const HOOK_FILE = path.join(WEB_ROOT, 'src', 'hooks.server.ts');
const HOOK_ANCHOR = 'export const handle = sequence(';
const PRODUCT_FILE = path.join(INFRA_ROOT, 'product.ts');
const BACKEND_SETTING_ANCHOR = '\t\tenvironment: {';
const MIGRATION_FILE = path.join(REPO_ROOT, MIGRATION_GATE);
const CANARY_NAMES = ['AUTH_E2E_TEST_SECRET', 'SENTRY_AUTH_TOKEN'] as const;
const CLOUD_CREDENTIALS =
	/^(CLOUDFLARE_\w*|WORKERS_SUBDOMAIN|CONVEX_PROJECT_ID|CONVEX_ACCESS_TOKEN)$/;
const PREVIEW_ADMIN = 'admin@preview.dev';
const GATE_FAULT = 'RESEND_API_KEY';
const INCOMPLETE_PROVIDER =
	/Convex provider configuration is incomplete or invalid for its capability profile/;
const SEED_REFUSED =
	'Preview admin seeding failed. Check that PREVIEW_ADMIN_PASSWORD in the environment of the deploy is set and has at most 256 characters.';
const MIGRATED_KEY = /\|[0-9a-f]{32,}/;
const FAILED = /^fail\b/;
const STARTED = /^(creating|updating)\b/;
const REPLACED = /^(creating replacement|replacing|replaced|deleting|deleted|creating|created)\b/;
const UPDATE_FAILED =
	/DockerServiceUpdateFailed|Update of service "[^"]+" ended in rollback_completed/;

const PREPARED = /^(created|updated)\b/;
const FOREIGN_REVISION = '1'.padStart(40, '0');
const STACK_VOLUMES = ['BackendData', 'ProxyData'] as const;

export type VerdictId =
	| 'V1'
	| 'V2'
	| 'V3'
	| 'V4'
	| 'V5'
	| 'V6'
	| 'V7'
	| 'V8'
	| 'V9'
	| 'V10'
	| 'V11'
	| 'V12'
	| 'V13'
	| 'V14'
	| 'V15'
	| 'V16'
	| 'V17'
	| 'V18'
	| 'A8';

export type SharedVerdictId = 'P1' | 'P2' | 'P3' | 'P4' | 'P5' | 'P6' | 'P7' | 'P8';

export interface Verdict {
	readonly id: VerdictId | SharedVerdictId;
	readonly name: string;
	readonly parts: ReadonlyArray<readonly [passed: boolean, observed: string]>;
}

export const passed = (verdict: Verdict) => verdict.parts.every(([ok]) => ok);

export interface Sample {
	readonly at: number;
	readonly ms: number;
	readonly outcome: number | string;
}

export interface Poll {
	readonly samples: readonly Sample[];
}

export interface Task {
	readonly id: string;
	readonly state: string;
	readonly at: string;
}

const failedSample = ({ outcome }: Sample) =>
	typeof outcome === 'string' || outcome < 200 || outcome > 299;

const listed = (samples: readonly Sample[]) =>
	samples.length > 0
		? ` (${samples
				.slice(0, 3)
				.map(({ at, ms, outcome }) => `${new Date(at).toISOString()} ${outcome} after ${ms} ms`)
				.join(', ')})`
		: '';

const pollPart = (poll: Poll, since = Number.NEGATIVE_INFINITY) => {
	const judged = poll.samples.filter(({ at, ms }) => at + ms >= since);
	const failed = judged.filter(failedSample);
	const earlier = poll.samples.filter(
		(sample) => sample.at + sample.ms < since && failedSample(sample)
	);
	return [
		judged.length > 0 && failed.length === 0,
		`poll ${failed.length} of ${judged.length} requests ${Number.isFinite(since) ? 'since the update started ' : ''}failed${listed(failed)}${earlier.length > 0 ? `, ${earlier.length} before it${listed(earlier)}` : ''}`
	] as const;
};

const lines = (log: string) => log.split('\n').flatMap((raw) => parseLogLine(raw) ?? []);

const planned = (log: string, fqn: string) =>
	lines(log)
		.filter((line) => line.fqn === fqn)
		.map((line) => /^[a-z]+/.exec(line.text)?.[0])[0];

const plannedPart = (log: string, expected: Readonly<Record<string, string>>) => {
	const actual = Object.keys(expected).map((fqn) => [fqn, planned(log, fqn) ?? 'absent'] as const);
	return [
		actual.every(([fqn, action]) => action === expected[fqn]),
		`plan ${actual.map(([fqn, action]) => `${fqn} ${action}`).join(', ')}`
	] as const;
};

const unchangedPart = (
	name: string,
	before: string | null | undefined,
	after: string | null | undefined
) =>
	[
		Boolean(before) && before === after,
		`${name} ${before || 'unknown'} -> ${after || 'unknown'}`
	] as const;

const markerPart = (name: string, marker: string, served: string | null) =>
	[
		served === marker,
		`${name} ${served === marker ? 'served' : `not served (${served ?? 'nothing'})`}`
	] as const;

const sessionPart = (moment: string, before: boolean, after: boolean) =>
	[
		before && after,
		`session ${before ? 'read' : 'not read'} before, ${after ? 'read' : 'not read'} after ${moment}`
	] as const;

export const nanos = (timestamp: string) => {
	const match = /^(.+?)(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/.exec(timestamp);
	if (!match) throw new Error(`${timestamp} is no RFC 3339 time.`);
	const [, seconds, fraction = '', zone] = match;
	return (
		BigInt(Date.parse(`${seconds}${zone}`)) * 1_000_000n +
		BigInt(fraction.padEnd(9, '0').slice(0, 9))
	);
};

type Query = Answer | { readonly kind: 'value'; readonly value: unknown };

const answered = (query: Query) =>
	query.kind === 'value'
		? 'answered'
		: query.kind === 'not served'
			? query.detail
			: 'gave no answer';

export function firstRelease(observed: {
	readonly sha: string;
	readonly served: string | null;
	readonly encoding: string | null;
	readonly query: Query;
	readonly node?: Query;
	readonly image?: { readonly expected: string; readonly actual: string | undefined };
}): Verdict {
	const usable =
		observed.query.kind === 'value' &&
		isRecord(observed.query.value) &&
		'billing' in observed.query.value &&
		'ai' in observed.query.value;
	const { node, image } = observed;
	return {
		id: 'V1',
		name: 'The first release serves the head through the proxy, and its backend answers',
		parts: [
			[observed.served === observed.sha, `version.json serves ${observed.served ?? 'nothing'}`],
			[
				observed.encoding === 'zstd' || observed.encoding === 'gzip',
				`the landing page arrives with content-encoding ${observed.encoding ?? 'none'}`
			],
			[usable, `capabilities:getUsability ${answered(observed.query)}`],
			...(node
				? [
						[
							node.kind === 'value' &&
								typeof node.value === 'string' &&
								node.value.startsWith('node'),
							`Node action ${node.kind === 'value' ? `answered ${String(node.value)}` : answered(node)}`
						] as const
					]
				: []),
			...(image
				? [
						[
							image.actual === image.expected,
							`service image ${image.actual ?? 'unknown'}, passed ${image.expected}`
						] as const
					]
				: [])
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
	readonly updateStarted: string | undefined;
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
			pollPart(
				observed.poll,
				observed.updateStarted === undefined
					? undefined
					: Number(nanos(observed.updateStarted) / 1_000_000n)
			),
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

type Variables = Readonly<Record<string, string>>;

const changedNames = (before: Variables, after: Variables) =>
	[...new Set([...Object.keys(before), ...Object.keys(after)])]
		.filter((name) => before[name] !== after[name])
		.sort();

interface StoppedRelease {
	readonly exit: number;
	readonly log: string;
	readonly before: Reading;
	readonly after: Reading;
	readonly answer: Answer;
}

const stoppedRelease = (observed: StoppedRelease) => {
	const { before, after, answer } = observed;
	const parsed = lines(observed.log);
	const has = (fqn: string, test: (text: string) => boolean) =>
		parsed.some((line) => line.fqn === fqn && test(line.text));
	const pushed = has('Functions', (text) => text.startsWith('Pushing functions'));
	const afterPush = has('AfterPush', (text) => STARTED.test(text));
	const changed = KEPT_ROWS.filter(
		(row) => before.rows[row] === undefined || before.rows[row] !== after.rows[row]
	);
	return {
		has,
		stopped: !pushed && !afterPush,
		pushed: `Pushing functions ${pushed ? 'present' : 'absent'}, AfterPush ${afterPush ? 'started' : 'not started'}`,
		kept: [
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
				answer.kind === 'not served',
				`planted function ${answer.kind === 'not served' ? answer.detail : answer.kind}`
			]
		] as const
	};
};

export function failedBuild(
	observed: StoppedRelease & {
		readonly marker: string;
		readonly variables?: { readonly before: Variables; readonly after: Variables };
	}
): Verdict {
	const { variables } = observed;
	const release = stoppedRelease(observed);
	const buildFailed =
		observed.log.includes(observed.marker) && release.has('WebImage', (text) => FAILED.test(text));
	const changedVariables = variables && changedNames(variables.before, variables.after);
	return {
		id: 'V3',
		name: 'A failed image build stops the release before the function push',
		parts: [
			[observed.exit !== 0, `exit ${observed.exit}`],
			[
				buildFailed && release.stopped,
				`WebImage ${buildFailed ? 'failed on the planted postbuild' : 'did not fail on the planted postbuild'}, ${release.pushed}`
			],
			...release.kept,
			...(variables && changedVariables
				? [
						[
							Object.keys(variables.before).length > 0 && changedVariables.length === 0,
							changedVariables.length === 0
								? `${Object.keys(variables.before).length} backend variables unchanged`
								: `backend variables changed: ${changedVariables.join(', ')}`
						] as const
					]
				: [])
		]
	};
}

const REFUSED_IMAGES = {
	V13: 'An unpullable web image stops the release before the function push',
	V14: 'A web image from another commit stops the release before the function push'
} as const;

export function refusedImage(
	id: keyof typeof REFUSED_IMAGES,
	observed: StoppedRelease & { readonly refusal: string }
): Verdict {
	const release = stoppedRelease(observed);
	const prepared = release.has('Prepare', (text) => PREPARED.test(text));
	const checked = release.has('WebImage', (text) => STARTED.test(text));
	const refused = release.has('WebImage', (text) => text === observed.refusal);
	return {
		id,
		name: REFUSED_IMAGES[id],
		parts: [
			[observed.exit !== 0, `exit ${observed.exit}`],
			[
				prepared && checked && refused && release.stopped,
				`Prepare ${prepared ? 'finished' : 'did not finish'}, WebImage ${checked ? 'started' : 'not started'} and ${refused ? 'printed' : 'did not print'} "${observed.refusal}", ${release.pushed}`
			],
			...release.kept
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

interface UpdateStatus {
	readonly updateState: string | undefined;
	readonly updateStarted: string | undefined;
	readonly updateCompleted: string | undefined;
}

export function failedHandler(
	observed: UpdateStatus & {
		readonly exit: number;
		readonly marker: string;
		readonly served: string | null;
		readonly startedBefore: string | undefined;
		readonly tasks: { readonly before: string | undefined; readonly after: string | undefined };
		readonly poll: Poll;
	}
): Verdict {
	const { updateState, updateStarted, updateCompleted, startedBefore, tasks } = observed;
	const started = updateStarted === undefined ? undefined : nanos(updateStarted);
	return {
		id: 'V16',
		name: 'A release whose handler fails every request rolls back',
		parts: [
			[observed.exit !== 0, `exit ${observed.exit}`],
			[
				updateState === 'rollback_completed',
				`update status ${updateState ?? 'absent'} at ${updateCompleted ?? 'no time'}`
			],
			[
				started !== undefined && (startedBefore === undefined || started > nanos(startedBefore)),
				`update started ${updateStarted ?? 'never'}, the one before ${startedBefore ?? 'never'}`
			],
			[
				tasks.before !== undefined && tasks.before === tasks.after,
				`running task ${tasks.before ?? 'none'} -> ${tasks.after ?? 'none'}`
			],
			[
				observed.served === observed.marker,
				`previous marker ${observed.served === observed.marker ? 'served' : `not served (${observed.served ?? 'nothing'})`}`
			],
			pollPart(observed.poll, started === undefined ? undefined : Number(started / 1_000_000n))
		]
	};
}

export function exposure(observed: {
	readonly canaries: Readonly<Record<string, string>>;
	readonly places: Readonly<Record<string, string>>;
}): Verdict {
	const found = Object.entries(observed.places).flatMap(([place, text]) =>
		Object.entries(observed.canaries)
			.filter(([, value]) => value !== '' && text.includes(value))
			.map(([name]) => `${name} in ${place}`)
	);
	const empty = Object.entries(observed.places)
		.filter(([, text]) => text.trim() === '')
		.map(([place]) => place);
	const blank = Object.entries(observed.canaries)
		.filter(([, value]) => value === '')
		.map(([name]) => name);
	return {
		id: 'V5',
		name: 'No secret reaches the Docker CLI arguments, the logs, the image or the state',
		parts: [
			[
				blank.length === 0,
				blank.length === 0
					? `${Object.keys(observed.canaries).length} values searched`
					: `no value to search for ${blank.join(', ')}`
			],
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

export function keptBackend(observed: {
	readonly log: string;
	readonly before: { readonly signedIn: boolean };
	readonly after: { readonly signedIn: boolean };
}): Verdict {
	return {
		id: 'V7',
		name: 'An application release keeps the backend, its key and its data',
		parts: [
			plannedPart(observed.log, { Backend: 'noop', AdminKey: 'noop' }),
			[
				observed.before.signedIn && observed.after.signedIn,
				`session written before the release ${observed.before.signedIn ? 'read' : 'not read'} before, ${observed.after.signedIn ? 'read' : 'not read'} after`
			]
		]
	};
}

export interface Knobs {
	readonly backend: {
		readonly memory: number;
		readonly memorySwap: number;
		readonly stopSignal: string;
		readonly annotation: string | undefined;
		readonly environment: readonly string[];
		readonly swapAtStart: string;
		readonly swapAfterReload: string;
	};
	readonly web: {
		readonly limits: { readonly memory: number; readonly init: boolean };
		readonly swapAtStart: string;
	};
}

export function knobs(
	observed: Knobs,
	expected: {
		readonly backendMemory: number;
		readonly webMemory: number;
		readonly environment: Readonly<Record<string, string>>;
	}
): Verdict {
	const { backend, web } = observed;
	const missing = Object.entries(expected.environment)
		.filter(([name, value]) => !backend.environment.includes(`${name}=${value}`))
		.map(([name]) => name);
	return {
		id: 'V8',
		name: 'The backend and the web task run with their memory, swap and stop knobs',
		parts: [
			[
				backend.memory === expected.backendMemory && backend.memory === backend.memorySwap,
				`backend Memory ${backend.memory}, MemorySwap ${backend.memorySwap}`
			],
			[backend.stopSignal === 'SIGINT', `backend StopSignal ${backend.stopSignal || 'unset'}`],
			[
				backend.annotation === 'uint64 0',
				`backend MemorySwapMax annotation ${backend.annotation ?? 'absent'}`
			],
			[
				missing.length === 0,
				missing.length === 0
					? `backend environment holds ${Object.keys(expected.environment).length} product entries`
					: `backend environment lacks ${missing.join(', ')}`
			],
			[
				backend.swapAtStart === '0' && backend.swapAfterReload === '0',
				`backend memory.swap.max ${backend.swapAtStart} at start, ${backend.swapAfterReload} after daemon-reload`
			],
			[
				web.limits.memory === expected.webMemory && web.limits.init,
				`web service memory limit ${web.limits.memory}, init ${web.limits.init}`
			],
			[web.swapAtStart === '0', `web task memory.swap.max ${web.swapAtStart} at start`]
		]
	};
}

export function credentialFree(observed: {
	readonly names: readonly string[];
	readonly deployed: boolean;
}): Verdict {
	const held = observed.names.filter((name) => CLOUD_CREDENTIALS.test(name)).sort();
	return {
		id: 'V9',
		name: 'The rehearsal deploys without a Cloudflare or Convex Cloud credential',
		parts: [
			[
				held.length === 0,
				held.length === 0 ? 'no cloud credential set' : `set: ${held.join(', ')}`
			],
			[
				observed.deployed,
				`first deploy ${observed.deployed ? 'serves the head' : 'serves nothing'}`
			]
		]
	};
}

export interface Identity {
	readonly backend: string;
	readonly image: string;
	readonly data: string;
	readonly proxy: string;
	readonly proxyData: string;
}

export function appOnlyRelease(observed: {
	readonly log: string;
	readonly before: Identity;
	readonly after: Identity;
}): Verdict {
	const same = (key: keyof Identity) =>
		unchangedPart(key, observed.before[key], observed.after[key]);
	return {
		id: 'V10',
		name: 'An application release leaves the backend, its volume and the proxy alone',
		parts: [
			same('backend'),
			same('image'),
			same('data'),
			same('proxy'),
			plannedPart(observed.log, { Backend: 'noop', BackendData: 'noop', Proxy: 'noop' })
		]
	};
}

export function failedMigration(observed: {
	readonly exit: number;
	readonly log: string;
	readonly before: { readonly image: string | undefined; readonly marker: string };
	readonly after: { readonly image: string | undefined; readonly served: string | null };
	readonly recovery: {
		readonly exit: number;
		readonly marker: string;
		readonly served: string | null;
	};
}): Verdict {
	const pushed = lines(observed.log).some(
		(line) => line.fqn === 'Functions' && line.text.startsWith('Pushing functions')
	);
	const planted = [PLANTED_FAILURE, START_NOT_RUNNING].some((text) => observed.log.includes(text));
	const { before, after, recovery } = observed;
	return {
		id: 'V11',
		name: 'A failure after the push keeps the web release, and the next release recovers',
		parts: [
			[
				observed.exit !== 0 && pushed && planted,
				`exit ${observed.exit}, Pushing functions ${pushed ? 'present' : 'absent'}, AfterPush ${planted ? 'failed on the planted migration' : 'did not fail on the planted migration'}`
			],
			[
				before.image !== undefined &&
					before.image === after.image &&
					after.served === before.marker,
				`image ${before.image ?? 'unknown'} -> ${after.image ?? 'unknown'}, previous marker ${after.served === before.marker ? 'served' : `not served (${after.served ?? 'nothing'})`}`
			],
			[
				recovery.exit === 0 && recovery.served === recovery.marker,
				`recovery exit ${recovery.exit}, its marker ${recovery.served === recovery.marker ? 'served' : `not served (${recovery.served ?? 'nothing'})`}`
			]
		]
	};
}

export function missingSeed(observed: {
	readonly exit: number;
	readonly log: string;
	readonly marker: string;
	readonly served: string | null;
	readonly recovery: { readonly exit: number; readonly served: string | null };
}): Verdict {
	const parsed = lines(observed.log);
	const pushed = parsed.some(
		(line) => line.fqn === 'Functions' && line.text.startsWith('Pushing functions')
	);
	const refused = parsed.some(
		(line) => line.fqn === 'AfterPush' && line.text.includes(SEED_REFUSED)
	);
	const { marker, recovery } = observed;
	const recovered = markerPart('its marker', marker, recovery.served);
	return {
		id: 'V15',
		name: 'A preview without its admin password keeps the web release, and the password recovers it',
		parts: [
			[
				observed.exit !== 0 && pushed && refused,
				`exit ${observed.exit}, Pushing functions ${pushed ? 'present' : 'absent'}, AfterPush ${refused ? 'refused' : 'did not refuse'} the preview without a seeded admin`
			],
			markerPart('previous marker', marker, observed.served),
			[recovery.exit === 0 && recovered[0], `recovery exit ${recovery.exit}, ${recovered[1]}`]
		]
	};
}

export interface Standing extends Identity {
	readonly served: string | null;
	readonly task: string | undefined;
	readonly signedIn: boolean;
}

const refusedAdoption = (log: string, fqn: string) =>
	lines(log).some(
		(line) =>
			line.fqn === fqn &&
			FAILED.test(line.text) &&
			line.text.includes(`OwnedBySomeoneElse: Cannot adopt resource '${fqn}'`)
	);

export function recoveredStage(observed: {
	readonly before: Standing;
	readonly refused: Deploy & { readonly after: Standing };
	readonly adopted: {
		readonly exit: number;
		readonly marker: string;
		readonly after: Standing;
		readonly probeExit: number;
	};
	readonly next: Deploy;
}): Verdict {
	const { before, refused, adopted, next } = observed;
	const accepted = STACK_VOLUMES.filter((fqn) => !refusedAdoption(refused.log, fqn));
	return {
		id: 'V17',
		name: "A deploy without the stage's state changes nothing on the engine, and a deploy with adoption recovers the stage",
		parts: [
			[
				refused.exit !== 0 && accepted.length === 0,
				`exit ${refused.exit} without state, ${accepted.length === 0 ? `refused ${STACK_VOLUMES.join(' and ')}` : `did not refuse ${accepted.join(' and ')}`}`
			],
			...(['served', 'task', 'backend', 'image', 'data', 'proxy', 'proxyData'] as const).map(
				(key) => unchangedPart(`refused ${key}`, before[key], refused.after[key])
			),
			sessionPart('the refusal', before.signedIn, refused.after.signedIn),
			[adopted.exit === 0, `exit ${adopted.exit} with adoption`],
			markerPart('its marker', adopted.marker, adopted.after.served),
			[adopted.probeExit === 0, `probe exit ${adopted.probeExit}`],
			...(['data', 'proxyData'] as const).map((key) =>
				unchangedPart(`adopted ${key}`, before[key], adopted.after[key])
			),
			sessionPart('the adoption', before.signedIn, adopted.after.signedIn),
			[next.exit === 0, `exit ${next.exit} of the next deploy`],
			plannedPart(next.log, {
				Backend: 'noop',
				BackendData: 'noop',
				Proxy: 'noop',
				ProxyData: 'noop'
			})
		]
	};
}

export function retakenService(observed: {
	readonly exit: number;
	readonly marker: string;
	readonly served: string | null;
	readonly service: { readonly before: string; readonly after: string };
	readonly probeExit: number;
}): Verdict {
	return {
		id: 'V17',
		name: "A deploy without the stage's state takes its own service and network over",
		parts: [
			[observed.exit === 0, `exit ${observed.exit} without state or adoption`],
			unchangedPart('service', observed.service.before, observed.service.after),
			markerPart('its marker', observed.marker, observed.served),
			[observed.probeExit === 0, `probe exit ${observed.probeExit}`]
		]
	};
}

function longestSilence({ samples }: Poll) {
	const last = samples.at(-1);
	if (!last || failedSample(last)) return undefined;
	const answers = samples.filter((sample) => !failedSample(sample)).map(({ at, ms }) => at + ms);
	return answers
		.slice(1)
		.map((end, index) => {
			const from = answers[index] ?? end;
			return { from, ms: end - from };
		})
		.reduce<{ readonly from: number; readonly ms: number } | undefined>(
			(longest, silence) => (longest && longest.ms >= silence.ms ? longest : silence),
			undefined
		);
}

export function replacedBackend(
	observed: Deploy & {
		readonly before: Identity & { readonly signedIn: boolean };
		readonly after: Identity & { readonly signedIn: boolean };
		readonly probeExit: number;
		readonly poll: Poll;
	}
): Verdict {
	const { before, after } = observed;
	const silence = longestSilence(observed.poll);
	return {
		id: 'V18',
		name: 'A changed backend setting replaces the backend container and keeps its volume and the data',
		parts: [
			[observed.exit === 0, `exit ${observed.exit}`],
			plannedPart(observed.log, { Backend: 'replace', BackendData: 'noop' }),
			[
				before.backend !== '' && after.backend !== '' && before.backend !== after.backend,
				`backend ${before.backend || 'unknown'} -> ${after.backend || 'unknown'}`
			],
			unchangedPart('image', before.image, after.image),
			unchangedPart('data', before.data, after.data),
			sessionPart('the replacement', before.signedIn, after.signedIn),
			[observed.probeExit === 0, `probe exit ${observed.probeExit}`],
			[
				silence !== undefined,
				silence === undefined
					? 'Convex origin did not answer again'
					: `Convex origin answered no request for ${(silence.ms / 1000).toFixed(1)} s from ${new Date(silence.from).toISOString()}`
			]
		]
	};
}

export function productionGate(observed: {
	readonly origin: string;
	readonly stored: Variables;
	readonly exit: number;
	readonly log: string;
}): Verdict {
	const pushed = lines(observed.log).some(
		(line) => line.fqn === 'Functions' && line.text.startsWith('Pushing functions')
	);
	const refused = INCOMPLETE_PROVIDER.test(observed.log);
	return {
		id: 'V12',
		name: 'The production gates own the stack variables and refuse a backend with an incomplete provider',
		parts: [
			[
				observed.stored.SITE_URL === observed.origin &&
					observed.stored.CAPABILITY_PROFILE === 'production',
				`SITE_URL ${observed.stored.SITE_URL ?? 'unset'}, CAPABILITY_PROFILE ${observed.stored.CAPABILITY_PROFILE ?? 'unset'}`
			],
			[
				observed.exit !== 0 && refused && !pushed,
				`exit ${observed.exit}, Prepare ${refused ? 'refused' : 'did not refuse'} the backend without ${GATE_FAULT}, Pushing functions ${pushed ? 'present' : 'absent'}`
			]
		]
	};
}

export function internalReads(observed: {
	readonly signedIn: boolean;
	readonly page: string;
	readonly publicQueries: number;
}): Verdict {
	const loaded = observed.page.includes(PREVIEW_ADMIN) && /hasPassword:true/.test(observed.page);
	return {
		id: 'A8',
		name: 'A signed-in page reads the backend through CONVEX_INTERNAL_URL',
		parts: [
			[observed.signedIn, `preview admin ${observed.signedIn ? 'signed in' : 'did not sign in'}`],
			[
				loaded,
				`settings page ${loaded ? 'holds the server-loaded account' : 'holds no server-loaded account'}`
			],
			[
				observed.publicQueries === 0,
				`${observed.publicQueries} queries reached the public backend address during the page load`
			]
		]
	};
}

export interface Reply {
	readonly status: number | string;
	readonly body: string;
	readonly edgeCache?: string | null;
}

export interface Routes {
	readonly stage: string;
	readonly version: string | null;
	readonly instance: string | null;
	readonly marker: Reply;
	readonly jwks: string | null;
}

export function ownRoutes(observed: {
	readonly sha: string;
	readonly marker: string;
	readonly neighbour: Routes;
	readonly released: Routes;
}): Verdict {
	const { sha, marker, neighbour, released } = observed;
	const stages = [neighbour, released];
	const own = released.marker.status === 200 && released.marker.body === marker;
	const [first, second] = [neighbour.jwks, released.jwks];
	return {
		id: 'P1',
		name: 'Each of the 6 hosts reaches its own stage',
		parts: [
			...stages.map(
				({ stage, version }) =>
					[version === sha, `${stage} serves version ${version ?? 'nothing'}`] as const
			),
			[
				own,
				`${released.stage} ${own ? 'serves' : 'does not serve'} its marker (${released.marker.status})`
			],
			[
				neighbour.marker.status === 404,
				`${neighbour.stage} answers ${neighbour.marker.status} for that marker`
			],
			...stages.map(
				({ stage, marker: { edgeCache } }) =>
					[
						edgeCache === 'no-store',
						`${stage} tells the edge cache ${edgeCache ?? 'nothing'}`
					] as const
			),
			...stages.map(
				({ stage, instance }) =>
					[
						instance === `${PRODUCT.name}-${stage}`,
						`API of ${stage} is instance ${instance ?? 'unknown'}`
					] as const
			),
			[
				first !== null && second !== null && first !== second,
				first === null || second === null
					? `no JWKS from ${stages
							.filter(({ jwks }) => jwks === null)
							.map(({ stage }) => stage)
							.join(' and ')}`
					: `HTTP actions serve ${first === second ? 'the same JWKS on both stages' : '2 different JWKS'}`
			]
		]
	};
}

export interface Holding {
	readonly task: string;
	readonly backend: string;
	readonly data: string;
}

const heldParts = (stage: string, before: Holding, after: Holding) =>
	(['task', 'backend', 'data'] as const).map((key) =>
		unchangedPart(`${stage} ${key}`, before[key], after[key])
	);

export function undisturbedNeighbour(observed: {
	readonly neighbour: string;
	readonly exit: number;
	readonly log: string;
	readonly poll: Poll;
	readonly before: Holding;
	readonly after: Holding;
}): Verdict {
	return {
		id: 'P2',
		name: 'A release of one stage leaves its neighbour alone',
		parts: [
			[observed.exit === 0, `exit ${observed.exit}`],
			pollPart(observed.poll),
			...heldParts(observed.neighbour, observed.before, observed.after),
			plannedPart(observed.log, { Web: 'update', Backend: 'noop' })
		]
	};
}

export interface LiveUpdate {
	readonly stage: string;
	readonly signedIn: boolean;
	readonly updates: number;
	readonly error: string | undefined;
}

export function signedInUpdate(observed: readonly LiveUpdate[]): Verdict {
	return {
		id: 'P3',
		name: 'The seeded admin signs in and gets a live update',
		parts: observed.flatMap(({ stage, signedIn, updates, error }) => [
			[signedIn, `${stage} admin ${signedIn ? 'signed in' : 'did not sign in'}`] as const,
			[
				updates >= 2,
				`${stage} subscription got ${updates} of 2 values${error === undefined ? '' : `: ${error}`}`
			] as const
		])
	};
}

export interface Destroyed {
	readonly stage: string;
	readonly exit: number;
	readonly left: Readonly<Record<string, readonly string[]>>;
}

export function sharedCleanup(observed: {
	readonly destroyed: readonly [first: Destroyed, second: Destroyed];
	readonly tags: readonly string[];
	readonly sha: string;
	readonly served: string | null;
	readonly before: Holding;
	readonly after: Holding;
	readonly proxy: { readonly before: string; readonly after: string; readonly end: string };
	readonly network: string;
}): Verdict {
	const { destroyed, tags, proxy, network } = observed;
	const survivor = destroyed[1].stage;
	return {
		id: 'P4',
		name: 'A destroy removes its stage and leaves the neighbour, the proxy and the network',
		parts: [
			...destroyed.map(({ stage, exit, left }) => {
				const names = Object.entries(left).flatMap(([kind, found]) =>
					found.map((name) => `${kind} ${name}`)
				);
				return [
					exit === 0 && names.length === 0,
					`destroy of ${stage} exit ${exit}, left ${names.join(', ') || 'nothing'}`
				] as const;
			}),
			[
				tags.length === 2,
				`${survivor} had ${tags.length} image tags before its cleanup: ${tags.join(', ') || 'none'}`
			],
			[
				observed.served === observed.sha,
				`${survivor} serves version ${observed.served ?? 'nothing'}`
			],
			...heldParts(survivor, observed.before, observed.after),
			[
				proxy.before.startsWith('running ') && proxy.before === proxy.after,
				`proxy ${proxy.before || 'absent'} -> ${proxy.after || 'absent'}`
			],
			[
				proxy.end !== '' && proxy.end === proxy.before,
				`proxy ${proxy.end || 'absent'} after both destroys`
			],
			[network !== '', `shared network ${network || 'absent'}`]
		]
	};
}

const FREE_WEB_LIMIT_MS = 5_000;

export const failedLookups = (journal: string, name: string) =>
	journal
		.split('\n')
		.filter(
			(entry) =>
				entry.includes('[resolver] failed to query external DNS server') &&
				/question="([^"]*)"/.exec(entry)?.[1]?.includes(name)
		).length;

export function unservedHosts(observed: {
	readonly unknown: readonly Reply[];
	readonly webMs: number;
	readonly outsideName: string;
	readonly failedLookups: { readonly outside: number; readonly free: number };
	readonly stageNames: readonly Reply[];
	readonly foreign: Reply;
}): Verdict {
	return {
		id: 'P5',
		name: 'A host without a stage gets no stage',
		parts: [
			[
				observed.unknown.length === 3 && observed.unknown.every(({ status }) => status === 503),
				`3 hosts of a stage that does not run answered ${observed.unknown.map(({ status }) => status).join(', ')}`
			],
			[
				observed.webMs < FREE_WEB_LIMIT_MS,
				`web app of a stage that does not run answered after ${Math.round(observed.webMs)} ms`
			],
			[
				observed.outsideName === 'unknown',
				`example.com inside the proxy is ${observed.outsideName}`
			],
			[
				observed.failedLookups.outside > 0 && observed.failedLookups.free === 0,
				`Docker logged ${observed.failedLookups.outside} failed lookups of example.com and ${observed.failedLookups.free} of the stage that does not run`
			],
			[
				observed.stageNames.length === 3 &&
					observed.stageNames.every(({ status }) => status === 404),
				`3 hosts with the name of a running stage answered ${observed.stageNames.map(({ status }) => status).join(', ')}`
			],
			[observed.foreign.status === 404, `foreign domain answered ${observed.foreign.status}`]
		]
	};
}

const DECOYS = ['DEPLOY_ORIGIN', 'CONVEX_SELF_HOSTED_URL', 'CONVEX_SELF_HOSTED_SITE_URL'] as const;

export interface DeployedStage {
	readonly stage: string;
	readonly slot: string | undefined;
	readonly sha: unknown;
	readonly origins: readonly unknown[];
	readonly state: string;
	readonly secrets: Readonly<Record<string, string>>;
}

export function hostInputsOnly(observed: {
	readonly sha: string;
	readonly env: Readonly<Record<string, string | undefined>>;
	readonly stages: readonly DeployedStage[];
}): Verdict {
	const { sha, env, stages } = observed;
	const held = Object.keys(env)
		.filter((name) => env[name] && CLOUD_CREDENTIALS.test(name))
		.sort();
	const unset = DECOYS.filter((name) => !env[name]);
	const base = new URL(required(env, 'DEPLOY_PREVIEW_ORIGIN'));
	return {
		id: 'P6',
		name: 'Both stages deploy from the host inputs alone',
		parts: [
			[
				held.length === 0,
				held.length === 0 ? 'no cloud credential set' : `set: ${held.join(', ')}`
			],
			[
				unset.length === 0,
				unset.length === 0 ? `${DECOYS.length} wrong inputs set` : `unset: ${unset.join(', ')}`
			],
			...stages.flatMap(({ stage, slot, origins, state, secrets, ...deployed }) => {
				const expected = ['', 'convex-', 'convex-site-'].map(
					(role) => `${base.protocol}//${role}${slot}.${base.host}`
				);
				const own = expected.every((origin, index) => origins[index] === origin);
				const names = (matches: (value: string) => boolean) =>
					Object.entries(secrets)
						.filter(([, value]) => matches(value))
						.map(([name]) => name)
						.join(' and ');
				const unread = names((value) => value === '');
				const exposed = names((value) => value !== '' && state.includes(value));
				return [
					[deployed.sha === sha, `${stage} deployed ${String(deployed.sha ?? 'nothing')}`],
					[
						own,
						`${stage} origins ${origins.map((origin) => origin ?? 'none').join(', ')}${own ? '' : `, expected ${expected.join(', ')}`}`
					],
					[
						state !== '' && unread === '' && exposed === '',
						state === ''
							? `${stage} has no state files`
							: `${stage} state holds ${exposed || 'no secret'}${unread && `, unread: ${unread}`}`
					]
				] as const;
			})
		]
	};
}

export function handedOver(observed: {
	readonly slot: string;
	readonly exit: number;
	readonly before: { readonly instance: string | null; readonly signedIn: boolean };
	readonly after: {
		readonly stage: string;
		readonly instance: string | null;
		readonly oldSession: boolean;
		readonly newSession: boolean;
	};
}): Verdict {
	const { slot, exit, before, after } = observed;
	const expected = `${PRODUCT.name}-${after.stage}`;
	return {
		id: 'P7',
		name: 'An address passes to the next stage without the data of the last one',
		parts: [
			[exit === 0, `deploy of ${after.stage} on ${slot} exit ${exit}`],
			[
				before.instance !== null && before.instance !== expected && after.instance === expected,
				`${slot} instance ${before.instance ?? 'unknown'} -> ${after.instance ?? 'unknown'}`
			],
			[before.signedIn, `first stage ${before.signedIn ? 'read' : 'did not read'} its session`],
			[
				!after.oldSession,
				`${after.stage} ${after.oldSession ? 'accepts' : 'refuses'} the session of the first stage`
			],
			[
				after.newSession,
				`${after.stage} ${after.newSession ? 'reads' : 'does not read'} a session of its own`
			]
		]
	};
}

export interface Occupied {
	readonly backend: string;
	readonly started: string;
	readonly data: string;
	readonly signedIn: boolean;
}

export function releasedWithoutState(observed: {
	readonly exit: number;
	readonly probeExit: number;
	readonly marker: string;
	readonly served: string | null;
	readonly before: Occupied;
	readonly after: Occupied;
}): Verdict {
	const { exit, probeExit, marker, served, before, after } = observed;
	return {
		id: 'P8',
		name: 'A release without stored state keeps the backend, its data and the session',
		parts: [
			[exit === 0, `exit ${exit} without state`],
			markerPart('its marker', marker, served),
			[probeExit === 0, `probe exit ${probeExit}`],
			...(['backend', 'started', 'data'] as const).map((key) =>
				unchangedPart(key, before[key], after[key])
			),
			sessionPart('the release', before.signedIn, after.signedIn)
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
				encoding: 'utf8',
				maxBuffer: 64 * 1024 * 1024
			}).trim()
		: '';

const words = (text: string) => text.split('\n').filter(Boolean);

async function fetchText(url: string, init: RequestInit = {}): Promise<string | null> {
	try {
		const response = await fetch(url, {
			...init,
			headers: { 'cache-control': 'no-cache', ...init.headers },
			redirect: 'manual',
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
		});
		return response.ok ? (await response.text()).trim() : null;
	} catch {
		return null;
	}
}

async function servedVersion(stage: Stage): Promise<string | null> {
	const body = await fetchText(new URL(VERSION_PATH, stage.origin).href);
	try {
		const version: unknown = body === null ? undefined : JSON.parse(body);
		return isRecord(version) && typeof version.version === 'string' ? version.version : null;
	} catch {
		return null;
	}
}

async function pageEncoding(origin: string): Promise<string | null> {
	const response = await fetch(new URL('/en', origin).href, {
		headers: { accept: 'text/html', 'accept-encoding': 'gzip, zstd' },
		redirect: 'error',
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
	});
	await response.body?.cancel();
	return response.headers.get('content-encoding');
}

export async function whilePolling<T>(
	origin: string,
	action: () => Promise<T>,
	path = VERSION_PATH
): Promise<{ readonly result: T; readonly poll: Poll }> {
	const stop = poll(new URL(path, origin).href);
	const result = await action().finally(stop);
	return { result, poll: await stop() };
}

function poll(url: string) {
	const samples: Sample[] = [];
	let running = true;
	const loop = (async () => {
		while (running) {
			const at = Date.now();
			const outcome = await fetch(url, {
				headers: { 'cache-control': 'no-cache' },
				redirect: 'manual',
				keepalive: false,
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
			})
				.then(async (response) => {
					await response.arrayBuffer();
					return response.status;
				})
				.catch((error: unknown) => (error instanceof Error ? error.name : 'error'));
			samples.push({ at, ms: Date.now() - at, outcome });
			await Bun.sleep(Math.max(0, POLL_INTERVAL_MS - (Date.now() - at)));
		}
	})();
	return async (): Promise<Poll> => {
		running = false;
		await loop;
		return { samples };
	};
}

const service = (stage: Stage) => serviceName(stage, PRODUCT);

const serviceField = (stage: Stage, template: string) =>
	docker(stage, ['service', 'inspect', '--format', template, service(stage)]);

function updateStatus(stage: Stage): UpdateStatus {
	const status: unknown = JSON.parse(serviceField(stage, '{{json .UpdateStatus}}') || 'null');
	const field = (name: string) =>
		isRecord(status) && typeof status[name] === 'string' ? status[name] : undefined;
	return {
		updateState: field('State'),
		updateStarted: field('StartedAt'),
		updateCompleted: field('CompletedAt')
	};
}

const runningTask = (stage: Stage) =>
	words(
		docker(stage, ['service', 'ps', '--filter', 'desired-state=running', '--quiet', service(stage)])
	)[0];

const taskContainer = (stage: Stage) =>
	words(
		docker(stage, [
			'ps',
			'--quiet',
			'--filter',
			`label=com.docker.swarm.service.name=${service(stage)}`
		])
	)[0] ?? '';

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
	readonly shape: Shape;
	readonly sha: string;
	readonly env: NodeJS.ProcessEnv;
	readonly logs: string[];
}

async function dockerCommand(
	args: readonly string[],
	env: NodeJS.ProcessEnv,
	stdout: 'pipe' | 'ignore' | number
) {
	const child = Bun.spawn(['docker', ...args], {
		cwd: REPO_ROOT,
		env,
		stdin: 'ignore',
		stdout,
		stderr: 'inherit'
	});
	const [output, exit] = await Promise.all([
		child.stdout instanceof ReadableStream ? new Response(child.stdout).text() : '',
		child.exited
	]);
	if (exit !== 0) throw new Error(`docker ${args[0]} exited with ${exit}.`);
	return output.trim();
}

export async function buildImage(run: Pick<Run, 'stage' | 'sha' | 'env'>): Promise<string> {
	const { stage } = run;
	const backend = stage.backend;
	if (backend.kind !== 'selfHosted')
		throw new Error(`Stage ${stage.name} has no self-hosted backend.`);
	const map = imageBuildEnv({
		build: stage.build,
		origin: stage.origin,
		sha: run.sha,
		convex: { url: backend.url, siteUrl: backend.siteUrl }
	});
	const dir = mkdtempSync(path.join(tmpdir(), 'selfhost-image-'));
	const tag = `${REGISTRY}/${service(stage)}:${randomUUID()}`;
	try {
		const buildenv = path.join(dir, 'buildenv');
		writeFileSync(buildenv, map.lines, { mode: 0o600 });
		await dockerCommand(
			[
				'build',
				...IMAGE_BUILD_OPTIONS,
				'--file',
				'docker/node.Dockerfile',
				'--secret',
				`id=buildenv,src=${buildenv}`,
				...Object.entries(map.args).flatMap(([name, value]) => ['--build-arg', `${name}=${value}`]),
				'--tag',
				tag,
				'.'
			],
			run.env,
			2
		);
		return await pushed(run, tag);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

async function pushed(run: Pick<Run, 'stage' | 'env'>, tag: string): Promise<string> {
	await dockerCommand(['push', '--quiet', tag], run.env, 'ignore');
	const digests = await dockerCommand(
		['image', 'inspect', '--format', '{{json .RepoDigests}}', tag],
		run.env,
		'pipe'
	);
	const digest = (JSON.parse(digests) as string[]).find((ref) =>
		ref.startsWith(`${REGISTRY}/${service(run.stage)}@sha256:`)
	);
	if (!digest) throw new Error(`docker push of ${tag} named no digest.`);
	return digest;
}

async function relabeled(run: Run, base: string, revision: string): Promise<string> {
	const dir = mkdtempSync(path.join(tmpdir(), 'selfhost-label-'));
	const tag = `${REGISTRY}/${service(run.stage)}:${randomUUID()}`;
	try {
		writeFileSync(
			path.join(dir, 'Dockerfile'),
			`FROM ${base}\nLABEL ${REVISION_LABEL}=${revision}\n`
		);
		await dockerCommand(['build', ...IMAGE_BUILD_OPTIONS, '--tag', tag, dir], run.env, 2);
		return await pushed(run, tag);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

async function deploy(
	run: Run,
	change: () => () => void,
	{ image, args = [] }: { readonly image?: string; readonly args?: readonly string[] } = {}
): Promise<Deploy> {
	const undo = change();
	try {
		const web =
			run.shape === 'external' ? { DEPLOY_WEB_IMAGE: image ?? (await buildImage(run)) } : {};
		const child = Bun.spawn(
			[process.execPath, path.join(INFRA_ROOT, 'deploy.ts'), '--stage', run.stage.name, ...args],
			{
				cwd: REPO_ROOT,
				env: { ...run.env, ...web },
				stdin: 'ignore',
				stdout: 'pipe',
				stderr: 'pipe'
			}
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

const probe = ({ stage, sha, env }: Run): number =>
	Bun.spawnSync(
		[process.execPath, path.join(INFRA_ROOT, 'probe.ts'), '--stage', stage.name, '--sha', sha],
		{ cwd: REPO_ROOT, env, stdout: 'inherit', stderr: 'inherit' }
	).exitCode;

const unchanged = () => () => undefined;

/**
 * Lets the web server answer `MARKER_PATH` itself, from the module that the image preloads.
 * That module comes after the built app, so the image build keeps the layers of the app, and
 * adapter-node serves no static file that it did not list during the build.
 */
export const plantMarker = (dockerfile: string, marker: string): string =>
	plantAfter(
		DOCKERFILE,
		dockerfile,
		SERVER_PRELOAD_ANCHOR,
		`RUN echo "import { Server } from 'node:http'; const emit = Server.prototype.emit; Server.prototype.emit = function (name, request, response) { return name === 'request' && request.url === '${MARKER_PATH}' ? response.end('${marker}') : emit.apply(this, arguments); };" >> exit-status.mjs\n`
	);

const writeMarker = (marker: string) => () => {
	const dockerfile = readFileSync(DOCKERFILE, 'utf8');
	writeFileSync(DOCKERFILE, plantMarker(dockerfile, marker));
	return () => writeFileSync(DOCKERFILE, dockerfile);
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

function plantAfter(file: string, source: string, anchor: string, text: string): string {
	const matches = source.split(anchor).length - 1;
	if (matches !== 1)
		throw new Error(
			`${path.relative(REPO_ROOT, file)} no longer matches the plant: "${anchor}" occurs ${matches} times.`
		);
	return source.replace(anchor, () => `${anchor}${text}`);
}

export const plantThrowingHook = (source: string, marker: string): string =>
	plantAfter(
		HOOK_FILE,
		source,
		HOOK_ANCHOR,
		`
	async ({ event, resolve }) => {
		if (!building) throw new Error('${marker}');
		return resolve(event);
	},`
	);

export const plantBackendSetting = (source: string): string =>
	plantAfter(PRODUCT_FILE, source, BACKEND_SETTING_ANCHOR, " SELFHOST_REHEARSAL: 'replaced',");

const changeBackendSetting = () => {
	const product = readFileSync(PRODUCT_FILE, 'utf8');
	writeFileSync(PRODUCT_FILE, plantBackendSetting(product));
	return () => writeFileSync(PRODUCT_FILE, product);
};

const failEveryRequest = (marker: string) => () => {
	const hook = readFileSync(HOOK_FILE, 'utf8');
	const throwing = plantThrowingHook(hook, marker);
	const undoMarker = writeMarker(marker)();
	writeFileSync(HOOK_FILE, throwing);
	return () => {
		writeFileSync(HOOK_FILE, hook);
		undoMarker();
	};
};

const planted = (write: () => void) => () => {
	const saved = files(PLANTED_ROOTS);
	write();
	return () => restore(saved);
};

const plantFailedBuild = (marker: string) => planted(() => plant(marker));

const plantFailedMigration = (marker: string) => () => {
	const undoMarker = writeMarker(marker)();
	const gate = readFileSync(MIGRATION_FILE, 'utf8');
	writeFileSync(MIGRATION_FILE, plantFailure(gate));
	return () => {
		writeFileSync(MIGRATION_FILE, gate);
		undoMarker();
	};
};

const NODE_GROUP = path.join(BACKEND_ROOT, 'confect', 'selfhostNode');

const NODE_ACTION_FILES = {
	[`${NODE_GROUP}.spec.ts`]: `import { FunctionSpec, GroupSpec } from '@confect/core';
import * as Schema from 'effect/Schema';

export default GroupSpec.makeNode().addFunction(
	FunctionSpec.publicNodeAction({ name: 'runtime', returns: () => Schema.String })
);
`,
	[`${NODE_GROUP}.impl.ts`]: `import { FunctionImpl, GroupImpl } from './_generated/server';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import spec from './selfhostNode.spec';

export default GroupImpl.make(spec).pipe(
	Layer.provide([
		FunctionImpl.make(spec, 'runtime', () => Effect.sync(() => \`node \${process.version}\`))
	]),
	GroupImpl.finalize
);
`
};

export function plantNodeAction(): void {
	for (const [file, source] of Object.entries(NODE_ACTION_FILES)) writeFileSync(file, source);
}

const backendUrl = (stage: Stage, state: unknown) =>
	stage.backend.kind === 'selfHosted'
		? stage.backend.url
		: (() => {
				const backend = entry(state, 'Backend', stage.name);
				return isRecord(backend) && isRecord(backend.attr) ? backend.attr.url : undefined;
			})();

async function read(run: Run): Promise<Reading & { readonly convexUrl: unknown }> {
	const state = await stageState(run.env, run.stage.name);
	const row = (fqn: (typeof KEPT_ROWS)[number]) => {
		const value = entry(state, fqn, run.stage.name);
		return value === undefined ? undefined : JSON.stringify(value);
	};
	return {
		rows: { Functions: row('Functions'), AfterPush: row('AfterPush'), Web: row('Web') },
		image: serviceField(run.stage, '{{.Spec.TaskTemplate.ContainerSpec.Image}}') || undefined,
		served: await servedVersion(run.stage),
		convexUrl: backendUrl(run.stage, state)
	};
}

async function call(convexUrl: unknown, kind: 'query' | 'action', path: string): Promise<Query> {
	if (!backendOrigin(convexUrl)) return { kind: 'no answer' };
	try {
		const response = await fetch(new URL(`/api/${kind}`, convexUrl).href, {
			method: 'POST',
			redirect: 'error',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ path, format: 'convex_encoded_json', args: [{}] }),
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS * 3)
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

async function adminKey(run: Run): Promise<string> {
	const { backend } = run.stage;
	if (backend.kind !== 'selfHosted') throw new Error('A Convex Cloud stage has no admin key.');
	if (backend.form === 'external') return Redacted.value(backend.adminKey);
	const revealed = JSON.stringify(
		await alchemyState(run.env, `${STACK_NAME}/${run.stage.name}/AdminKey`, true)
	);
	const instance = `${PRODUCT.name}-${run.stage.name}`;
	const key = new RegExp(`${instance}${MIGRATED_KEY.source}`).exec(revealed)?.[0];
	if (!key) throw new Error('The stage state holds no admin key.');
	return key;
}

function convex(run: Run, key: string, args: readonly string[]): string {
	const { backend } = run.stage;
	if (backend.kind !== 'selfHosted') throw new Error('A Convex Cloud stage takes no admin key.');
	const result = spawnSync('bunx', ['convex', ...args], {
		cwd: WEB_ROOT,
		encoding: 'utf8',
		env: {
			...run.env,
			CONVEX_DEPLOY_KEY: '',
			CONVEX_DEPLOYMENT: '',
			CONVEX_SELF_HOSTED_URL: backend.url,
			CONVEX_SELF_HOSTED_ADMIN_KEY: key
		},
		stdio: ['ignore', 'pipe', 'pipe']
	});
	if (result.status !== 0)
		throw new Error(`convex ${args.slice(0, 2).join(' ')} exited ${result.status}.`);
	return result.stdout;
}

const variables = (run: Run, key: string): Variables =>
	Object.fromEntries(
		convex(run, key, ['env', 'list', '--include-values'])
			.split('\n')
			.flatMap((line) => {
				const separator = line.indexOf('=');
				return separator > 0 ? [[line.slice(0, separator), line.slice(separator + 1)]] : [];
			})
	);

async function signIn(stage: Stage, password: string): Promise<string | undefined> {
	try {
		const response = await fetch(new URL('/api/auth/sign-in/email', stage.origin).href, {
			method: 'POST',
			redirect: 'manual',
			headers: { 'content-type': 'application/json', origin: stage.origin },
			body: JSON.stringify({ email: PREVIEW_ADMIN, password }),
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS * 3)
		});
		const cookies = response.headers.getSetCookie().map((cookie) => cookie.split(';')[0]);
		return response.ok && cookies.length > 0 ? cookies.join('; ') : undefined;
	} catch {
		return undefined;
	}
}

const settingsPage = async (stage: Stage, cookie: string | undefined) =>
	cookie === undefined
		? ''
		: ((await fetchText(new URL('/en/app/settings', stage.origin).href, {
				headers: { cookie }
			})) ?? '');

const signedIn = async (stage: Stage, cookie: string | undefined) =>
	(await settingsPage(stage, cookie)).includes(PREVIEW_ADMIN);

function publicQueries(stage: Stage, since: string): number {
	const proxy = `${PRODUCT.name}-${stage.name}-proxy`;
	return docker(stage, ['logs', '--since', since, proxy])
		.split('\n')
		.filter((line) => line.includes('"uri":"/api/query') && line.includes(':3210')).length;
}

function identity(stage: Stage): Identity {
	const inspect = (args: readonly string[]) => {
		try {
			return docker(stage, args);
		} catch {
			return '';
		}
	};
	const backend = backendName(stage, PRODUCT);
	const proxy = `${PRODUCT.name}-${stage.name}-proxy`;
	return {
		backend: inspect(['inspect', '--format', '{{.Id}}', backend]),
		image: inspect(['inspect', '--format', '{{.Image}}', backend]),
		data: inspect(['volume', 'inspect', '--format', '{{.CreatedAt}}', `${backend}-data`]),
		proxy: inspect(['inspect', '--format', '{{.Id}}', proxy]),
		proxyData: inspect(['volume', 'inspect', '--format', '{{.CreatedAt}}', `${proxy}-data`])
	};
}

const bytes = (size: string) => {
	const match = /^(\d+)([kmg])?$/i.exec(size);
	const unit = { k: 1024, m: 1024 ** 2, g: 1024 ** 3 }[match?.[2]?.toLowerCase() ?? ''] ?? 1;
	return Number(match?.[1] ?? 0) * unit;
};

function readKnobs(stage: Stage): Knobs {
	const backend = backendName(stage, PRODUCT);
	const inspected = JSON.parse(docker(stage, ['inspect', backend])) as Array<{
		HostConfig: { Memory: number; MemorySwap: number; Annotations?: Record<string, string> };
		Config: { StopSignal?: string; Env?: string[] };
	}>;
	const container = inspected[0];
	const swap = (name: string) =>
		docker(stage, ['exec', name, 'cat', '/sys/fs/cgroup/memory.swap.max']);
	const webSwap = swap(taskContainer(stage));
	const backendSwap = swap(backend);
	const reload = spawnSync('sudo', ['-n', 'systemctl', 'daemon-reload'], { encoding: 'utf8' });
	const afterReload =
		reload.status === 0 ? swap(backend) : `not read (daemon-reload exited ${reload.status})`;
	const limits = JSON.parse(
		serviceField(stage, '{{json .Spec.TaskTemplate.Resources.Limits}}') || '{}'
	) as { MemoryBytes?: number };
	return {
		backend: {
			memory: container?.HostConfig.Memory ?? 0,
			memorySwap: container?.HostConfig.MemorySwap ?? 0,
			stopSignal: container?.Config.StopSignal ?? '',
			annotation: container?.HostConfig.Annotations?.['org.systemd.property.MemorySwapMax'],
			environment: container?.Config.Env ?? [],
			swapAtStart: backendSwap,
			swapAfterReload: afterReload
		},
		web: {
			limits: {
				memory: limits.MemoryBytes ?? 0,
				init: serviceField(stage, '{{.Spec.TaskTemplate.ContainerSpec.Init}}') === 'true'
			},
			swapAtStart: webSwap
		}
	};
}

const stateDir = (stage: Stage) =>
	path.join(INFRA_ROOT, '.alchemy', 'state', STACK_NAME, stage.name);

export async function withoutState<T extends { readonly exit: number }>(
	dir: string,
	aside: string,
	recover: () => Promise<T>
): Promise<T> {
	mkdirSync(path.dirname(aside), { recursive: true });
	renameSync(dir, aside);
	let recovered = false;
	try {
		const result = await recover();
		recovered = result.exit === 0;
		return result;
	} finally {
		if (recovered) rmSync(aside, { recursive: true });
		else {
			rmSync(dir, { recursive: true, force: true });
			renameSync(aside, dir);
		}
	}
}

const loseState = <T extends { readonly exit: number }>(stage: Stage, recover: () => Promise<T>) =>
	withoutState(stateDir(stage), path.join(INFRA_ROOT, '.alchemy', 'aside', stage.name), recover);

function stateFiles(run: Run): string {
	const dir = stateDir(run.stage);
	return existsSync(dir)
		? readdirSync(dir, { recursive: true, withFileTypes: true })
				.filter((item) => item.isFile())
				.map((item) => readFileSync(path.join(item.parentPath, item.name), 'utf8'))
				.join('\n')
		: '';
}

async function refusedRelease(run: Run, image: string, reason: string) {
	const before = await read(run);
	const marker = `selfhost-${randomUUID()}`;
	const attempt = await deploy(
		run,
		planted(() => plantFunction(marker)),
		{ image }
	);
	return {
		...attempt,
		refusal: refusal(image, reason),
		before,
		after: await read(run),
		answer: await plantedAnswer(before.convexUrl, marker)
	};
}

async function rehearse(stage: Stage, shape: Shape, sha: string): Promise<Verdict[]> {
	const dir = mkdtempSync(path.join(tmpdir(), 'selfhost-'));
	try {
		docker(stage, ['run', '--detach', '--name', BYSTANDER, BYSTANDER_IMAGE, 'sleep', 'infinity']);
		const recorded = recordedDocker(dir);
		const canaries = Object.fromEntries(
			CANARY_NAMES.map((name) => [name, process.env[name] || `canary-${randomUUID()}`])
		);
		const run: Run = {
			stage,
			shape,
			sha,
			env: { ...process.env, ...canaries, DOCKER_BIN: recorded.bin },
			logs: []
		};
		const verdicts: Verdict[] = [];
		const step = async (id: VerdictId, body: () => Promise<Verdict>) => {
			verdicts.push(await body().catch((error: unknown) => failure(id, error)));
		};
		const selfHosted = shape !== 'mixed';
		const key = selfHosted ? await adminKey(run) : '';
		const first = await read(run);

		if (selfHosted)
			await step('V9', async () =>
				credentialFree({
					names: Object.keys(process.env).filter((name) => process.env[name]),
					deployed: first.served === sha
				})
			);

		await step('V1', async () =>
			firstRelease({
				sha,
				served: first.served,
				encoding: await pageEncoding(stage.origin),
				query: await call(first.convexUrl, 'query', 'capabilities:getUsability'),
				...(shape === 'managed' && {
					node: await call(first.convexUrl, 'action', 'selfhostNode:runtime')
				}),
				...(shape === 'external' && {
					image: { expected: process.env.DEPLOY_WEB_IMAGE ?? '', actual: first.image }
				})
			})
		);

		const password = process.env.PREVIEW_ADMIN_PASSWORD ?? '';
		const cookie = shape === 'managed' ? await signIn(stage, password) : undefined;
		if (shape === 'managed')
			await step('A8', async () => {
				const since = new Date().toISOString();
				const page = await settingsPage(stage, cookie);
				return internalReads({
					signedIn: cookie !== undefined,
					page,
					publicQueries: publicQueries(stage, since)
				});
			});

		if (shape === 'external')
			await step('V12', async () => {
				const stored = variables(run, key);
				const value = stored[GATE_FAULT];
				if (!value) throw new Error(`The backend holds no ${GATE_FAULT} to restore.`);
				convex(run, key, ['env', 'remove', GATE_FAULT]);
				try {
					const attempt = await deploy(run, unchanged);
					return productionGate({ origin: stage.origin, stored, ...attempt });
				} finally {
					convex(run, key, ['env', 'set', GATE_FAULT, value]);
				}
			});

		if (shape === 'external') {
			await step('V13', async () =>
				refusedImage(
					'V13',
					await refusedRelease(
						run,
						`${REGISTRY}/${service(stage)}@sha256:${'0'.repeat(64)}`,
						PULL_FAILED
					)
				)
			);
			await step('V14', async () => {
				const { image } = await read(run);
				if (!image) throw new Error(`Stage ${stage.name} serves no web image to relabel.`);
				const foreign = await relabeled(run, image, FOREIGN_REVISION);
				return refusedImage(
					'V14',
					await refusedRelease(run, foreign, otherRevision(FOREIGN_REVISION, sha))
				);
			});
		}

		if (shape !== 'external')
			await step('V3', async () => {
				const before = await read(run);
				const variablesBefore = selfHosted ? variables(run, key) : undefined;
				const marker = `selfhost-${randomUUID()}`;
				const attempt = await deploy(run, plantFailedBuild(marker));
				const after = await read(run);
				return failedBuild({
					marker,
					...attempt,
					before,
					after,
					answer: await plantedAnswer(before.convexUrl, marker),
					...(variablesBefore && {
						variables: { before: variablesBefore, after: variables(run, key) }
					})
				});
			});

		const marker = `selfhost-${randomUUID()}`;
		const kept = shape === 'managed' ? identity(stage) : undefined;
		const sessionBefore = shape === 'managed' && (await signedIn(stage, cookie));
		let markerLog = '';
		await step('V2', async () => {
			const old = runningTask(stage);
			const { result: attempt, poll: polled } = await whilePolling(stage.origin, () =>
				deploy(run, writeMarker(marker))
			);
			markerLog = attempt.log;
			const current = runningTask(stage);
			const probeExit = probe(run);
			return rollout({
				marker,
				served: await fetchText(new URL(MARKER_PATH, stage.origin).href),
				log: attempt.log,
				tasks:
					old && current && old !== current
						? { started: task(stage, current), stopped: task(stage, old) }
						: undefined,
				poll: polled,
				probeExit,
				...updateStatus(stage)
			});
		});

		if (shape === 'managed' && kept) {
			await step('V7', async () =>
				keptBackend({
					log: markerLog,
					before: { signedIn: sessionBefore },
					after: { signedIn: await signedIn(stage, cookie) }
				})
			);
			await step('V10', async () =>
				appOnlyRelease({ log: markerLog, before: kept, after: identity(stage) })
			);
		}

		if (shape === 'managed')
			await step('V15', async () => {
				const servedMarker = () => fetchText(new URL(MARKER_PATH, stage.origin).href);
				const attempt = await deploy(
					{ ...run, env: { ...run.env, PREVIEW_ADMIN_PASSWORD: '' } },
					writeMarker(`selfhost-${randomUUID()}`)
				);
				const served = await servedMarker();
				const recovery = await deploy(run, writeMarker(marker));
				return missingSeed({
					...attempt,
					marker,
					served,
					recovery: { exit: recovery.exit, served: await servedMarker() }
				});
			});

		await step('V4', async () => {
			const { result: attempt, poll: polled } = await whilePolling(stage.origin, () =>
				deploy(run, crashAtStart(`selfhost-${randomUUID()}`))
			);
			return crashedRollout({
				...attempt,
				marker,
				served: await fetchText(new URL(MARKER_PATH, stage.origin).href),
				poll: polled
			});
		});

		if (shape === 'managed')
			await step('V8', async () =>
				knobs(readKnobs(stage), {
					backendMemory: bytes(PRODUCT.backend.memory),
					webMemory: bytes(PRODUCT.web.memory),
					environment: { ...PRODUCT.backend.environment, ...PRODUCT.backend.previewEnvironment }
				})
			);

		await step('V16', async () => {
			const before = runningTask(stage);
			const { updateStarted: startedBefore } = updateStatus(stage);
			const { result: attempt, poll: polled } = await whilePolling(
				stage.origin,
				() => deploy(run, failEveryRequest(`selfhost-${randomUUID()}`)),
				HANDLER_PATH
			);
			return failedHandler({
				exit: attempt.exit,
				marker,
				served: await fetchText(new URL(MARKER_PATH, stage.origin).href),
				...updateStatus(stage),
				startedBefore,
				tasks: { before, after: runningTask(stage) },
				poll: polled
			});
		});

		if (selfHosted)
			await step('V11', async () => {
				const before =
					serviceField(stage, '{{.Spec.TaskTemplate.ContainerSpec.Image}}') || undefined;
				const attempt = await deploy(run, plantFailedMigration(`selfhost-${randomUUID()}`));
				const after = {
					image: serviceField(stage, '{{.Spec.TaskTemplate.ContainerSpec.Image}}') || undefined,
					served: await fetchText(new URL(MARKER_PATH, stage.origin).href)
				};
				const recovered = `selfhost-${randomUUID()}`;
				const recovery = await deploy(run, writeMarker(recovered));
				return failedMigration({
					...attempt,
					before: { image: before, marker },
					after,
					recovery: {
						exit: recovery.exit,
						marker: recovered,
						served: await fetchText(new URL(MARKER_PATH, stage.origin).href)
					}
				});
			});

		const standing = async (): Promise<Standing> => ({
			...identity(stage),
			served: await fetchText(new URL(MARKER_PATH, stage.origin).href),
			task: runningTask(stage),
			signedIn: await signedIn(stage, cookie)
		});

		if (shape === 'managed')
			await step('V17', async () => {
				const before = await standing();
				const recovered = `selfhost-${randomUUID()}`;
				const { refused, ...adopted } = await loseState(stage, async () => {
					const attempt = await deploy(run, unchanged);
					const after = await standing();
					const adoption = await deploy(run, writeMarker(recovered), { args: ['--adopt'] });
					return { exit: adoption.exit, refused: { ...attempt, after } };
				});
				const after = await standing();
				const probeExit = probe(run);
				return recoveredStage({
					before,
					refused,
					adopted: { ...adopted, marker: recovered, after, probeExit },
					next: await deploy(run, writeMarker(recovered))
				});
			});

		if (shape === 'external')
			await step('V17', async () => {
				const before = serviceField(stage, '{{.ID}}');
				const recovered = `selfhost-${randomUUID()}`;
				const { exit } = await loseState(stage, () => deploy(run, writeMarker(recovered)));
				return retakenService({
					exit,
					marker: recovered,
					served: await fetchText(new URL(MARKER_PATH, stage.origin).href),
					service: { before, after: serviceField(stage, '{{.ID}}') },
					probeExit: probe(run)
				});
			});

		if (shape === 'managed')
			await step('V18', async () => {
				const before = await standing();
				const { result: attempt, poll: polled } = await whilePolling(
					checkedBackend(stage).url,
					() => deploy(run, changeBackendSetting),
					BACKEND_VERSION_PATH
				);
				return replacedBackend({
					...attempt,
					before,
					after: await standing(),
					probeExit: probe(run),
					poll: polled
				});
			});

		await step('V5', async () => {
			const image = serviceField(stage, '{{.Spec.TaskTemplate.ContainerSpec.Image}}');
			const secrets: Record<string, string> = {
				...(selfHosted && { 'admin key': key }),
				...(shape === 'managed' && { 'admin key after the recovery': await adminKey(run) }),
				...(managedBackend(stage) && {
					CONVEX_INSTANCE_SECRET: process.env.CONVEX_INSTANCE_SECRET ?? ''
				})
			};
			return exposure({
				canaries: { ...canaries, ...secrets },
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
					'stack state':
						process.env.DEPLOY_STATE === 'local'
							? stateFiles(run)
							: JSON.stringify(await stageState(process.env, stage.name))
				}
			});
		});
		return verdicts;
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

const inspected = (stage: Stage, args: readonly string[]) => {
	try {
		return docker(stage, args);
	} catch {
		return '';
	}
};

const holding = (stage: Stage): Holding => {
	const { backend, data } = identity(stage);
	const [task = ''] = words(
		inspected(stage, [
			'service',
			'ps',
			'--filter',
			'desired-state=running',
			'--quiet',
			service(stage)
		])
	);
	return { task, backend, data };
};

const dockerJournal = (since: number) =>
	execFileSync(
		'sudo',
		['-n', 'journalctl', '--unit', 'docker', '--since', `@${since}`, '--quiet', '--output', 'cat'],
		{ encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }
	);

const sharedProxy = (stage: Stage) =>
	inspected(stage, [
		'inspect',
		'--format',
		'{{.State.Status}} {{.Id}} {{.State.StartedAt}}',
		previewHost().proxy
	]);

function stageObjects(stage: Stage): Destroyed['left'] {
	const prefix = `${PRODUCT.name}-${stage.name}-`;
	const list = (args: readonly string[]) =>
		words(docker(stage, args)).filter((name) => name.startsWith(prefix));
	return {
		service: list(['service', 'ls', '--format', '{{.Name}}']),
		container: list(['ps', '--all', '--format', '{{.Names}}']),
		volume: list(['volume', 'ls', '--format', '{{.Name}}']),
		image: list(['image', 'ls', '--format', '{{.Repository}}:{{.Tag}}'])
	};
}

async function reply(
	url: string,
	headers: Record<string, string> = {},
	redirect: 'manual' | 'follow' = 'manual'
): Promise<Reply> {
	try {
		const response = await fetch(url, {
			headers: { 'cache-control': 'no-cache', ...headers },
			redirect,
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS * 3)
		});
		return {
			status: response.status,
			body: (await response.text()).trim(),
			edgeCache: response.headers.get('cloudflare-cdn-cache-control')
		};
	} catch (error) {
		return { status: error instanceof Error ? error.name : 'error', body: '' };
	}
}

const NUDGE = makeFunctionReference<'query', Record<string, never>, number>(
	'users:getPasskeyNudgeDismissal'
);
const DISMISS_NUDGE = makeFunctionReference<'mutation', Record<string, never>, null>(
	'users:dismissPasskeyNudge'
);

async function sessionToken(stage: Stage, cookie: string): Promise<string | undefined> {
	const { body } = await reply(new URL('/api/auth/convex/token', stage.origin).href, { cookie });
	try {
		const session: unknown = JSON.parse(body);
		return isRecord(session) && typeof session.token === 'string' ? session.token : undefined;
	} catch {
		return undefined;
	}
}

async function liveUpdate(
	stage: Stage,
	backend: ManagedBackend,
	password: string
): Promise<LiveUpdate> {
	const cookie = await signIn(stage, password);
	const token = cookie === undefined ? undefined : await sessionToken(stage, cookie);
	const ended = (updates: number, error?: string): LiveUpdate => ({
		stage: stage.name,
		signedIn: cookie !== undefined,
		updates,
		error
	});
	if (token === undefined) return ended(0, 'no session token');
	const client = new ConvexClient(backend.url, {
		skipConvexDeploymentUrlCheck: true,
		logger: false
	});
	const { promise, resolve } = Promise.withResolvers<LiveUpdate>();
	const values: number[] = [];
	const failed = (error: unknown) =>
		resolve(ended(values.length, error instanceof Error ? error.message : String(error)));
	const timer = setTimeout(
		() => failed(`no further value within ${LIVE_UPDATE_MS / 1000} s`),
		LIVE_UPDATE_MS
	);
	try {
		client.setAuth(async () => token);
		client.onUpdate(
			NUDGE,
			{},
			(value) => {
				if (values.includes(value)) return;
				values.push(value);
				if (values.length === 1) client.mutation(DISMISS_NUDGE, {}).catch(failed);
				else resolve(ended(values.length));
			},
			failed
		);
		return await promise;
	} finally {
		clearTimeout(timer);
		await client.close();
	}
}

function checkedBackend(stage: Stage): ManagedBackend {
	const backend = managedBackend(stage);
	if (!backend || stage.kind !== 'preview' || stage.build !== 'preview')
		throw new Error(`Stage ${stage.name} runs no managed backend with a seeded admin.`);
	return backend;
}

const checkSignIn = (stage: Stage) =>
	liveUpdate(stage, checkedBackend(stage), required(process.env, 'PREVIEW_ADMIN_PASSWORD'));

async function cleanOnFreshRunner(run: Run): Promise<number> {
	const config = mkdtempSync(path.join(tmpdir(), 'selfhost-docker-config-'));
	try {
		return await Bun.spawn(
			[
				process.execPath,
				path.join(INFRA_ROOT, 'cleanup.ts'),
				'host',
				'--stage',
				run.stage.name,
				'--retire'
			],
			{
				cwd: REPO_ROOT,
				env: { ...run.env, DEPLOY_PREVIEW_SLOT: '', DOCKER_CONFIG: config },
				stdio: ['ignore', 'inherit', 'inherit']
			}
		).exited;
	} finally {
		rmSync(config, { recursive: true, force: true });
	}
}

async function deployedStage(run: Run): Promise<DeployedStage> {
	const { name } = run.stage;
	const output = await alchemyState(run.env, `${STACK_NAME}/${name}/output`, false).catch(
		() => undefined
	);
	const field = (key: string) => (isRecord(output) ? output[key] : undefined);
	return {
		stage: name,
		slot: run.stage.slot,
		sha: field('sha'),
		origins: [field('siteUrl'), field('convexUrl'), field('convexSiteUrl')],
		state: stateFiles(run),
		secrets: {
			'the instance secret': run.env.CONVEX_INSTANCE_SECRET ?? '',
			'the admin key': await adminKey(run).catch(() => '')
		}
	};
}

const actionsKeys = (stage: Stage) =>
	fetchText(new URL('/api/auth/convex/jwks', checkedBackend(stage).siteUrl).href);

async function shareHost(sha: string): Promise<Verdict[]> {
	const onSlot = (name: string, slot: string): Run => {
		const env = { ...process.env, DEPLOY_PREVIEW_SLOT: slot };
		const stage = resolveStage(name, env, (_kind, platformUrl) => platformUrl);
		return { stage, shape: 'managed', sha, env, logs: [] };
	};
	const [first, second] = SHARED_REHEARSALS;
	const [neighbour, released] = [onSlot(first, 'slot-1'), onSlot(second, 'slot-2')];
	const successor = onSlot(second, 'slot-1');
	const password = required(process.env, 'PREVIEW_ADMIN_PASSWORD');
	const runs = [neighbour, released] as const;
	const verdicts: Verdict[] = [];
	const step = async (id: SharedVerdictId, body: () => Promise<Verdict>) => {
		verdicts.push(await body().catch((error: unknown) => failure(id, error)));
	};
	const instanceOf = (stage: Stage) =>
		fetchText(new URL('/instance_name', checkedBackend(stage).url).href);
	const firstRoutes = async ({ stage }: Run) => ({
		stage: stage.name,
		version: await servedVersion(stage),
		instance: await instanceOf(stage)
	});
	const routesBefore = [await firstRoutes(neighbour), await firstRoutes(released)] as const;

	await step('P6', async () =>
		hostInputsOnly({
			sha,
			env: process.env,
			stages: [await deployedStage(neighbour), await deployedStage(released)]
		})
	);

	const marker = `selfhost-${randomUUID()}`;
	await step('P2', async () => {
		const before = holding(neighbour.stage);
		const { result, poll: polled } = await whilePolling(neighbour.stage.origin, () =>
			deploy(released, writeMarker(marker))
		);
		return undisturbedNeighbour({
			neighbour: neighbour.stage.name,
			...result,
			poll: polled,
			before,
			after: holding(neighbour.stage)
		});
	});

	await step('P3', async () =>
		signedInUpdate([await checkSignIn(neighbour.stage), await checkSignIn(released.stage)])
	);
	for (const { stage } of runs)
		for (const [role, container] of [
			['backend', backendName(stage, PRODUCT)],
			['web', taskContainer(stage)]
		] as const)
			console.log(
				`memory.peak ${stage.name} ${role} ${inspected(stage, ['exec', container, 'cat', '/sys/fs/cgroup/memory.peak']) || 'unread'}`
			);

	await step('P1', async () => {
		const routes = async (index: 0 | 1): Promise<Routes> => ({
			...routesBefore[index],
			marker: await reply(new URL(MARKER_PATH, runs[index].stage.origin).href, {}, 'follow'),
			jwks: await actionsKeys(runs[index].stage)
		});
		return ownRoutes({ sha, marker, neighbour: await routes(0), released: await routes(1) });
	});

	await step('P5', async () => {
		const { origin } = neighbour.stage;
		const free = (url: string) => reply(url.replace('slot-1', FREE_SLOT));
		const byName = (url: string) =>
			reply(url, { host: new URL(url).host.replace('slot-1', neighbour.stage.name) });
		const { url, siteUrl } = checkedBackend(neighbour.stage);
		const since = Math.floor(Date.now() / 1000);
		const startedAt = performance.now();
		const web = await free(origin);
		const webMs = performance.now() - startedAt;
		const unknown = [web, await free(url), await free(siteUrl)];
		const outsideName = docker(neighbour.stage, [
			'exec',
			previewHost().proxy,
			'sh',
			'-c',
			'timeout 3 getent hosts example.com || echo unknown'
		]);
		const journal = dockerJournal(since);
		return unservedHosts({
			unknown,
			webMs,
			outsideName,
			failedLookups: {
				outside: failedLookups(journal, 'example.com'),
				free: failedLookups(journal, `${PRODUCT.name}-${FREE_SLOT}-`)
			},
			stageNames: [await byName(origin), await byName(url), await byName(siteUrl)],
			foreign: await reply(origin, { host: 'foreign.example' })
		});
	});

	const oldCookie = await signIn(neighbour.stage, password);
	const slotBefore = {
		instance: routesBefore[0].instance,
		signedIn: await signedIn(neighbour.stage, oldCookie)
	};

	await step('P4', async () => {
		const survivor = released.stage;
		const before = holding(survivor);
		const proxyBefore = sharedProxy(survivor);
		const remove = async (run: Run): Promise<Destroyed> => ({
			stage: run.stage.name,
			exit: await cleanOnFreshRunner(run),
			left: stageObjects(run.stage)
		});
		const removed = await loseState(neighbour.stage, () => remove(neighbour));
		const kept = {
			served: await servedVersion(survivor),
			after: holding(survivor),
			proxyAfter: sharedProxy(survivor)
		};
		const tags = stageObjects(survivor).image ?? [];
		docker(survivor, ['rm', '--force', backendName(survivor, PRODUCT)]);
		const last = await remove(released);
		return sharedCleanup({
			destroyed: [removed, last],
			tags,
			sha,
			served: kept.served,
			before,
			after: kept.after,
			proxy: { before: proxyBefore, after: kept.proxyAfter, end: sharedProxy(survivor) },
			network: inspected(survivor, [
				'network',
				'inspect',
				'--format',
				'{{.Name}}',
				previewHost().network
			])
		});
	});

	const { stage } = successor;
	let cookie: string | undefined;
	await step('P7', async () => {
		const { exit } = await deploy(successor, unchanged, { args: ['--adopt'] });
		cookie = await signIn(stage, password);
		return handedOver({
			slot: 'slot-1',
			exit,
			before: slotBefore,
			after: {
				stage: stage.name,
				instance: await instanceOf(stage),
				oldSession: await signedIn(stage, oldCookie),
				newSession: await signedIn(stage, cookie)
			}
		});
	});

	await step('P8', async () => {
		const occupied = async (): Promise<Occupied> => {
			const { backend, data } = identity(stage);
			const started = inspected(stage, [
				'inspect',
				'--format',
				'{{.State.StartedAt}}',
				backendName(stage, PRODUCT)
			]);
			return { backend, data, started, signedIn: await signedIn(stage, cookie) };
		};
		const before = await occupied();
		const stateless = `selfhost-${randomUUID()}`;
		const { exit } = await loseState(stage, () =>
			deploy(successor, writeMarker(stateless), { args: ['--adopt'] })
		);
		return releasedWithoutState({
			exit,
			probeExit: probe(successor),
			marker: stateless,
			served: await fetchText(new URL(MARKER_PATH, stage.origin).href),
			before,
			after: await occupied()
		});
	});
	const cleaned = await cleanOnFreshRunner(successor);
	if (cleaned !== 0)
		verdicts.push(failure('P4', `destroy of ${stage.name} on slot-1 exit ${cleaned}`));
	return verdicts.sort((a, b) => a.id.localeCompare(b.id));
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

const isStage = (name: string): name is StageName => name in SHAPES;

async function main(argv: readonly string[]): Promise<number> {
	const { values, positionals } = parseArgs({
		args: [...argv],
		options: { stage: { type: 'string' }, sha: { type: 'string' } },
		allowPositionals: true,
		strict: true
	});
	const name = values.stage ?? '';
	const [command = 'rehearse'] = positionals;
	if (command === 'shared') {
		if (!values.sha) throw new Error('--sha is required.');
		return report('Self-hosted shared previews', await shareHost(values.sha));
	}
	if (command === 'auth') {
		const stage = resolveStage(name, process.env, (_kind, platformUrl) => platformUrl);
		return report(`Sign-in on stage ${name}`, [signedInUpdate([await checkSignIn(stage)])]);
	}
	if (!isStage(name))
		throw new Error(
			`The rehearsal plants faults on stages ${Object.keys(SHAPES).join(', ')} only.`
		);
	const shape = SHAPES[name];
	const stage = resolveStage(name, process.env, (_kind, platformUrl) => platformUrl);
	if (stage.web.kind !== 'docker') throw new Error(`Stage ${name} has no Docker web target.`);
	const title = `Self-hosted ${shape} rehearsal`;
	switch (command) {
		case 'cleanup':
			return report(`${title} cleanup`, [leftovers(stage)]);
		case 'plant':
			plantNodeAction();
			return 0;
		case 'image':
			if (!values.sha) throw new Error('--sha is required.');
			console.log(await buildImage({ stage, sha: values.sha, env: process.env }));
			return 0;
		case 'rehearse':
			if (!values.sha) throw new Error('--sha is required.');
			return report(title, await rehearse(stage, shape, values.sha));
		default:
			throw new Error(`Unknown command ${command}.`);
	}
}

if (import.meta.main) {
	process.exitCode = await main(process.argv.slice(2)).catch((error: unknown) => {
		console.log(`FAIL  ${error instanceof Error ? error.message : String(error)}`);
		return 1;
	});
}
