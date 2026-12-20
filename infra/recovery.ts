import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { ConvexHttpClient } from 'convex/browser';
import { makeFunctionReference } from 'convex/server';
import { REPO_ROOT, WEB_ROOT } from './app.ts';
import { blankCredentials } from './credentials.ts';
import { ALCHEMY_CLI, ENTRY_ENV, INFRA_ROOT } from './deploy.ts';
import { required } from './inputs.ts';
import { CLOUDFLARE_API, isRecord, STATE_READ_ENV, stateJson } from './probe.ts';
import { STACK_NAME } from './product.ts';
import { parseLogLine } from './rehearsal.ts';
import { cloudflareWorker, resolveStage } from './stage.ts';

export const STAGE = 'shadow';
export const MIGRATION_GATE = 'apps/web/scripts/release/migrations.ts';
export const PLANTED_FAILURE =
	'Recovery rehearsal: the planted failure stopped the gate after start.';
export const START_NOT_RUNNING = 'Recovery rehearsal: start did not reply running.';
export const READ_KEY_ACTIONS = ['deployment:data:view'] as const;
export const EXPIRY_MARGIN_MS = 5 * 60_000;

const READ_KEY_LIFETIME_MS = 31 * 60_000;
const SETTLE_DEADLINE_MS = 10 * 60_000;
const SETTLE_INTERVAL_MS = 15_000;
const REQUEST_TIMEOUT_MS = 20_000;
const RETIRE_TIMEOUT_MS = 2_000;
const CREATE_WAIT_MS = 3_000;
const ROW_LIMIT = 10_000;
const VERSION_PAGES = 50;
const CONVEX_API = 'https://api.convex.dev/v1';
const PREVIEW_ADMIN = 'admin@preview.dev';
const SEEDED = '=== Preview Admin Seeded ===';
const SEED_FAILED = 'Preview admin seeding failed';
const SETTLED = new Set(['created', 'updated']);
const FIXTURE_THREAD =
	/^e2e-fixture-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-run5$/;
const STOP_ORDERING =
	'the failed attempt changed what the Worker serves; the ordering claim does not hold';
const STOP_CLEAN = 'the clean run left a trace; no destroy until it is understood';
const STOP_DESTROY = 'destroy left a resource; delete nothing by hand without a check';

const PHASES = ['baseline', 'fail', 'clean', 'destroy'] as const;

type Phase = (typeof PHASES)[number];

const PLANT = [
	{
		find: ["\t\t\t\t`${migration.module}:${attempt === 0 ? 'start' : 'status'}`", '\t\t\t],'].join(
			'\n'
		),
		replace: [
			"\t\t\t\t`${migration.module}:${attempt === 0 ? 'start' : 'status'}`,",
			`\t\t\t\t...(planted && attempt === 0 ? [${JSON.stringify(JSON.stringify({ restart: true }))}] : [])`,
			'\t\t\t],'
		].join('\n')
	},
	{
		find: "\t\tif (progress.status === 'complete') {",
		replace: [
			"\t\tif (planted && attempt === 0 && progress.status !== 'running')",
			`\t\t\tthrow new DeploymentError('configuration', ${JSON.stringify(START_NOT_RUNNING)});`,
			`\t\tif (planted && attempt === 0) throw new DeploymentError('configuration', ${JSON.stringify(PLANTED_FAILURE)});`,
			"\t\tif (progress.status === 'complete') {"
		].join('\n')
	},
	{
		find: '\tconst run = onTarget(execution, target);',
		replace: [
			'\tconst run = onTarget(execution, target);',
			'\tconst planted = migration === AI_CHAT_HISTORY;'
		].join('\n')
	}
] as const;

export function plantFailure(source: string): string {
	return PLANT.reduce((text, { find, replace }, index) => {
		const matches = text.split(find).length - 1;
		if (matches !== 1)
			throw new Error(
				`${MIGRATION_GATE} no longer matches the plant: anchor ${index + 1} occurs ${matches} times.`
			);
		return text.replace(find, () => replace);
	}, source);
}

export interface Line {
	readonly name: string;
	readonly passed: boolean;
	readonly ids?: string;
	readonly stop?: string;
}

export interface ListedKey {
	readonly id: number;
	readonly name: string;
	readonly creationTime: number;
	readonly expiresAt: number | null;
	readonly allowedActions: readonly string[];
}

export interface WorkerReading {
	readonly deployment: string;
	readonly traffic: readonly string[];
	readonly versions: readonly string[];
}

export interface Served {
	readonly versionId: string | null;
	readonly sha: string | null;
}

export interface Snapshot {
	readonly worker: WorkerReading;
	readonly served: Served;
	readonly state: unknown;
}

export interface Progress {
	readonly version: number;
	readonly status: string;
	readonly processed: number;
}

export interface DataReading {
	readonly threads: readonly string[];
	readonly migration: readonly string[];
	readonly seed?: SeedTables;
}

export interface SeedTables {
	readonly users: readonly string[];
	readonly accounts: readonly string[];
	readonly preferences: readonly string[];
}

export interface Generation {
	readonly status: string | undefined;
	readonly keyId: number;
	readonly expiresAt: number | undefined;
}

const iso = (ms: number | undefined) => (ms === undefined ? 'unknown' : new Date(ms).toISOString());

const digest = (line: string) => createHash('sha256').update(line).digest('hex').slice(0, 16);

function parseDocument(line: string): Record<string, unknown> | undefined {
	try {
		const parsed: unknown = JSON.parse(line);
		return isRecord(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

const documentId = (line: string) => String(parseDocument(line)?._id ?? 'unknown');

export const documentLines = (stdout: string) =>
	stdout
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line !== '');

export const fixtureRows = (threads: readonly string[]) =>
	threads.filter((line) => {
		const threadId = parseDocument(line)?.threadId;
		return typeof threadId === 'string' && FIXTURE_THREAD.test(threadId);
	});

export function migrationProgress(lines: readonly string[]): Progress | undefined {
	const [document, ...rest] = lines.map(parseDocument);
	if (document === undefined || rest.length > 0) return undefined;
	const { version, status, processed } = document;
	return typeof version === 'number' && typeof status === 'string' && typeof processed === 'number'
		? { version, status, processed }
		: undefined;
}

export const settledInTime = (migration: readonly string[], readAt: number, deadline: number) =>
	readAt <= deadline && migrationProgress(migration)?.status === 'complete';

const progressIds = (progress: Progress | undefined) =>
	progress === undefined
		? 'unreadable'
		: `version ${progress.version}, status ${progress.status}, processed ${progress.processed}`;

export function seedDocuments(
	tables: SeedTables | undefined
): ReadonlyMap<string, string> | undefined {
	if (tables === undefined) return undefined;
	const users = tables.users.filter((line) => parseDocument(line)?.email === PREVIEW_ADMIN);
	const [user, ...others] = users;
	const userId = user === undefined ? undefined : parseDocument(user)?._id;
	if (user === undefined || others.length > 0 || typeof userId !== 'string') return undefined;
	const owned = [
		...tables.accounts.filter((line) => parseDocument(line)?.userId === userId),
		...tables.preferences.filter((line) => {
			const document = parseDocument(line);
			return document?.userId === userId || document?.email === PREVIEW_ADMIN;
		})
	];
	return new Map([user, ...owned].map((line) => [documentId(line), line]));
}

const sameDocuments = (
	before: ReadonlyMap<string, string> | undefined,
	after: ReadonlyMap<string, string> | undefined
) =>
	before !== undefined &&
	after !== undefined &&
	before.size === after.size &&
	[...before].every(([id, line]) => after.get(id) === line);

const field = (value: unknown, key: string) => (isRecord(value) ? value[key] : undefined);

export const stateEntry = (state: unknown, fqn: string) =>
	field(state, `${STACK_NAME}/${STAGE}/${fqn}`);

const stateStatus = (state: unknown, fqn: string) => {
	const status = field(stateEntry(state, fqn), 'status');
	return typeof status === 'string' ? status : undefined;
};

export function runKeyGenerations(state: unknown): readonly Generation[] {
	const generations: Generation[] = [];
	for (let node = stateEntry(state, 'RunKey'); isRecord(node); node = node.old) {
		const keyId = field(node.attr, 'keyId');
		const expiresAt = field(node.attr, 'expiresAt');
		if (typeof keyId === 'number')
			generations.push({
				status: typeof node.status === 'string' ? node.status : undefined,
				keyId,
				expiresAt: typeof expiresAt === 'number' ? expiresAt : undefined
			});
	}
	return generations;
}

export function backendOf(state: unknown): { readonly name: string; readonly url: string } {
	const attr = field(stateEntry(state, 'Backend'), 'attr');
	const name = field(attr, 'deploymentName');
	const url = field(attr, 'url');
	if (typeof name !== 'string' || typeof url !== 'string')
		throw new Error(`${STACK_NAME}/${STAGE}/Backend holds no deployment.`);
	return { name, url };
}

const webState = (state: unknown) => {
	const web = stateEntry(state, 'Web');
	return JSON.stringify([field(web, 'status'), field(web, 'attr')]);
};

export function listedKeys(body: unknown): readonly ListedKey[] {
	if (!Array.isArray(body)) throw new Error('Convex listed no deploy keys.');
	return body.flatMap((key: unknown) => {
		const { id, name, creationTime, expiresAt, allowedActions } = isRecord(key) ? key : {};
		return typeof id === 'number' &&
			typeof name === 'string' &&
			typeof creationTime === 'number' &&
			Array.isArray(allowedActions)
			? [
					{
						id,
						name,
						creationTime,
						expiresAt: typeof expiresAt === 'number' ? expiresAt : null,
						allowedActions: allowedActions.map(String)
					}
				]
			: [];
	});
}

export const findKey = (keys: readonly ListedKey[], name: string) =>
	keys
		.filter((key) => key.name === name || key.name.startsWith(`${name} (`))
		.toSorted((a, b) => b.creationTime - a.creationTime)[0];

export const dataViewOnly = (key: ListedKey | undefined) =>
	key !== undefined &&
	key.allowedActions.length === READ_KEY_ACTIONS.length &&
	READ_KEY_ACTIONS.every((action) => key.allowedActions.includes(action));

export function latestDeployment(
	body: unknown
): Pick<WorkerReading, 'deployment' | 'traffic'> | undefined {
	const deployments = field(field(body, 'result'), 'deployments');
	if (!Array.isArray(deployments)) return undefined;
	const [latest] = deployments
		.filter((item: unknown) => typeof field(item, 'id') === 'string')
		.toSorted(
			(a: unknown, b: unknown) =>
				Date.parse(String(field(b, 'created_on'))) - Date.parse(String(field(a, 'created_on')))
		);
	const versions = field(latest, 'versions');
	if (latest === undefined || !Array.isArray(versions)) return undefined;
	return {
		deployment: String(field(latest, 'id')),
		traffic: versions
			.map((version: unknown) => `${field(version, 'version_id')}@${field(version, 'percentage')}`)
			.sort()
	};
}

export function versionPage(body: unknown): {
	readonly ids: readonly string[];
	readonly total: number | undefined;
} {
	const items = field(field(body, 'result'), 'items');
	const total = field(field(body, 'result_info'), 'total_count');
	return {
		ids: Array.isArray(items)
			? items.flatMap((item: unknown) => {
					const id = field(item, 'id');
					return typeof id === 'string' ? [id] : [];
				})
			: [],
		total: typeof total === 'number' ? total : undefined
	};
}

export function oneAccount(body: unknown, accountId: string): Line {
	const accounts = field(body, 'result');
	return {
		name: 'The preview token reaches exactly one account, the configured one',
		passed:
			Array.isArray(accounts) && accounts.length === 1 && field(accounts[0], 'id') === accountId
	};
}

const afterPushTexts = (log: string | null) =>
	(log ?? '').split('\n').flatMap((raw) => {
		const line = parseLogLine(raw);
		return line?.fqn === 'AfterPush' ? [line.text.trim()] : [];
	});

export function afterPushOutcome(log: string | null): 'planted' | 'not running' | undefined {
	const texts = afterPushTexts(log);
	if (!texts.some((text) => /^fail\b/.test(text))) return undefined;
	if (texts.some((text) => text.includes(START_NOT_RUNNING))) return 'not running';
	return texts.some((text) => text.includes(PLANTED_FAILURE)) ? 'planted' : undefined;
}

export function seedSucceeded(log: string | null): boolean {
	const texts = afterPushTexts(log);
	return texts.includes(SEEDED) && !texts.some((text) => text.includes(SEED_FAILED));
}

const fixtureIds = (rows: readonly string[]) =>
	rows.length === 1 && rows[0] !== undefined
		? `row ${documentId(rows[0])} sha256 ${digest(rows[0])}`
		: `${rows.length} rows`;

const servedIds = (served: Served) =>
	`versionId ${served.versionId ?? 'unreadable'}, sha ${served.sha ?? 'unreadable'}`;

const sameList = (a: readonly string[], b: readonly string[]) =>
	a.length === b.length && a.every((item, index) => item === b[index]);

function oneFixture(threads: readonly string[]): Line {
	const rows = fixtureRows(threads);
	return { name: 'Exactly one run5 fixture row', passed: rows.length === 1, ids: fixtureIds(rows) };
}

export interface BaselineInput {
	readonly sha: string;
	readonly snapshot: Snapshot;
	readonly keys: readonly ListedKey[];
	readonly before: DataReading;
	readonly after: DataReading;
	readonly fixtureId: string;
}

export interface FailAttempt {
	readonly exit: number | null;
	readonly log: string | null;
	readonly before: Snapshot;
	readonly after: Snapshot;
}

export interface CleanRun {
	readonly sha: string;
	readonly exit: number | null;
	readonly probeExit: number | null;
	readonly log: string | null;
	readonly before: Snapshot & { readonly data: DataReading };
	readonly after: Snapshot & { readonly data: DataReading };
	readonly keys: readonly ListedKey[];
}

export interface DestroyRun {
	readonly exit: number | null;
	readonly workerStatus: number;
	readonly workerName: string;
	readonly deployments: unknown;
	readonly deploymentName: string;
	readonly stateFiles: readonly string[];
}

export const checks = {
	deployed: (exit: number | null, probeExit: number | null): Line[] => [
		{ name: 'Deploy exited 0', passed: exit === 0, ids: `exit ${exit ?? 'none'}` },
		{ name: 'Probe passed', passed: probeExit === 0 }
	],
	noFixture: (threads: readonly string[]): Line => ({
		name: 'No run5 fixture row before the plant',
		passed: fixtureRows(threads).length === 0,
		ids: `N ${threads.length}`
	}),
	baseline: (input: BaselineInput): Line[] => {
		const planted = fixtureRows(input.after.threads);
		return [
			{
				name: 'Worker deployment and versions read',
				passed: input.snapshot.worker.versions.length > 0,
				ids: `deployment ${input.snapshot.worker.deployment}, traffic ${input.snapshot.worker.traffic.join(' ')}, versions ${input.snapshot.worker.versions.join(' ')}`
			},
			{
				name: 'Stage serves the run SHA',
				passed: input.snapshot.served.sha === input.sha && input.snapshot.served.versionId !== null,
				ids: servedIds(input.snapshot.served)
			},
			{
				name: 'Fixture row planted, row count N + 1',
				passed:
					planted.length === 1 &&
					planted[0] !== undefined &&
					documentId(planted[0]) === input.fixtureId &&
					input.after.threads.length === input.before.threads.length + 1,
				ids: `${fixtureIds(planted)}, N ${input.before.threads.length}`
			},
			{
				name: 'Migration complete',
				passed: migrationProgress(input.after.migration)?.status === 'complete',
				ids: progressIds(migrationProgress(input.after.migration))
			},
			{
				name: 'Preview admin documents read',
				passed: seedDocuments(input.after.seed) !== undefined,
				ids: `${seedDocuments(input.after.seed)?.size ?? 0} documents`
			},
			{
				name: 'Stage deploy keys listed',
				passed: input.keys.length > 0,
				ids: input.keys
					.map((key) => `${key.id} expires ${iso(key.expiresAt ?? undefined)}`)
					.join(', ')
			}
		];
	},
	failPreconditions: (
		sha: string,
		snapshot: Snapshot,
		data: DataReading,
		checkoutClean: boolean
	): Line[] => [
		{
			name: 'Stage serves the run SHA before the failed attempt',
			passed: snapshot.served.sha === sha && snapshot.served.versionId !== null,
			ids: servedIds(snapshot.served)
		},
		oneFixture(data.threads),
		{
			name: 'Migration complete before the failed attempt',
			passed: migrationProgress(data.migration)?.status === 'complete',
			ids: progressIds(migrationProgress(data.migration))
		},
		{ name: 'Checkout unmodified before the plant', passed: checkoutClean }
	],
	failAttempt: ({ exit, log, before, after }: FailAttempt): Line[] => {
		const outcome = afterPushOutcome(log);
		const [failedKey] = runKeyGenerations(after.state);
		return [
			{
				name: 'Failed attempt exited nonzero',
				passed: exit !== null && exit !== 0,
				ids: `exit ${exit ?? 'none'}`
			},
			{
				name: 'AfterPush failed with the planted message after start replied running',
				passed: outcome === 'planted',
				...(outcome === 'not running' && {
					stop: 'start did not reply running, so the failed attempt started no work'
				})
			},
			{
				name: 'Latest Worker deployment unchanged',
				passed:
					after.worker.deployment === before.worker.deployment &&
					sameList(after.worker.traffic, before.worker.traffic),
				ids: `deployment ${after.worker.deployment}, was ${before.worker.deployment}`,
				stop: STOP_ORDERING
			},
			{
				name: 'No new Worker version',
				passed: sameList(after.worker.versions, before.worker.versions),
				ids: `versions ${after.worker.versions.join(' ')}`,
				stop: STOP_ORDERING
			},
			{
				name: 'Served versionId and SHA unchanged',
				passed:
					after.served.versionId !== null &&
					after.served.versionId === before.served.versionId &&
					after.served.sha === before.served.sha,
				ids: servedIds(after.served),
				stop: STOP_ORDERING
			},
			{
				name: 'AfterPush is updating',
				passed: stateStatus(after.state, 'AfterPush') === 'updating',
				ids: `AfterPush ${stateStatus(after.state, 'AfterPush') ?? 'absent'}`
			},
			{ name: 'Web state unchanged', passed: webState(after.state) === webState(before.state) },
			{
				name: 'RunKey is replaced, failed attempt key recorded',
				passed:
					stateStatus(after.state, 'RunKey') === 'replaced' && failedKey?.expiresAt !== undefined,
				ids: `key ${failedKey?.keyId ?? 'none'}, expiresAt ${iso(failedKey?.expiresAt)}`
			}
		];
	},
	unsettled: (): Line => ({
		name: 'Migration complete within 10 minutes',
		passed: false,
		ids: 'no complete reading by the deadline'
	}),
	failSettled: (before: DataReading, after: DataReading): Line[] => {
		const progress = migrationProgress(after.migration);
		const [baseline] = fixtureRows(before.threads);
		const settled = fixtureRows(after.threads);
		return [
			{
				name: 'Migration complete within 10 minutes',
				passed: progress?.status === 'complete',
				ids: progressIds(progress)
			},
			{
				name: 'Migration processed equals N + 1',
				passed: progress?.processed === before.threads.length && baseline !== undefined,
				ids: `processed ${progress?.processed ?? 'unreadable'}, N ${before.threads.length - 1}`
			},
			{
				name: 'Fixture row byte-identical to the baseline reading',
				passed: settled.length === 1 && settled[0] === baseline,
				ids: fixtureIds(settled)
			},
			{
				name: 'aiChatThreads row count unchanged',
				passed: after.threads.length === before.threads.length,
				ids: `${after.threads.length} rows`
			}
		];
	},
	expiry: (state: unknown, now: number): Line => {
		const [failed] = runKeyGenerations(state);
		return {
			name: 'Failed attempt key expired at least 5 minutes ago',
			passed:
				stateStatus(state, 'RunKey') === 'replaced' &&
				failed?.expiresAt !== undefined &&
				now >= failed.expiresAt + EXPIRY_MARGIN_MS,
			ids: `key ${failed?.keyId ?? 'none'}, expiresAt ${iso(failed?.expiresAt)}, now ${iso(now)}`
		};
	},
	cleanPreconditions: (data: DataReading, checkoutClean: boolean): Line[] => [
		{
			name: 'Migration complete before the clean run',
			passed: migrationProgress(data.migration)?.status === 'complete',
			ids: progressIds(migrationProgress(data.migration))
		},
		oneFixture(data.threads),
		{
			name: 'Preview admin documents read',
			passed: seedDocuments(data.seed) !== undefined,
			ids: `${seedDocuments(data.seed)?.size ?? 0} documents`
		},
		{ name: 'Checkout unmodified', passed: checkoutClean }
	],
	clean: (run: CleanRun): Line[] => {
		const replaced = runKeyGenerations(run.before.state).map((generation) => generation.keyId);
		const [cleanKey, ...stale] = runKeyGenerations(run.after.state);
		const listed = new Set(run.keys.map((key) => key.id));
		const left = replaced.filter((id) => listed.has(id));
		const [migrationBefore, ...extraBefore] = run.before.data.migration;
		const [migrationAfter, ...extraAfter] = run.after.data.migration;
		const progressAfter = migrationProgress(run.after.data.migration);
		const [fixtureBefore] = fixtureRows(run.before.data.threads);
		const fixtureAfter = fixtureRows(run.after.data.threads);
		return [
			{ name: 'Clean deploy exited 0', passed: run.exit === 0, ids: `exit ${run.exit ?? 'none'}` },
			{ name: 'Probe passed', passed: run.probeExit === 0 },
			{
				name: 'Served SHA is the run SHA and the versionId is new',
				passed:
					run.after.served.sha === run.sha &&
					run.after.served.versionId !== null &&
					run.after.served.versionId !== run.before.served.versionId,
				ids: `${servedIds(run.after.served)}, was ${run.before.served.versionId ?? 'unreadable'}`
			},
			{
				name: 'list_deploy_keys holds the clean key and no replaced key',
				passed:
					cleanKey !== undefined &&
					stale.length === 0 &&
					SETTLED.has(cleanKey.status ?? '') &&
					listed.has(cleanKey.keyId) &&
					!replaced.includes(cleanKey.keyId) &&
					left.length === 0,
				ids: `clean key ${cleanKey?.keyId ?? 'none'}, replaced ${replaced.join(' ')}, left ${left.join(' ') || 'none'}`,
				stop: STOP_CLEAN
			},
			{
				name: 'Migration progress document byte-identical before and after, status complete',
				passed:
					migrationBefore !== undefined &&
					extraBefore.length === 0 &&
					extraAfter.length === 0 &&
					migrationAfter === migrationBefore &&
					progressAfter?.status === 'complete',
				ids: `_id ${migrationAfter === undefined ? 'none' : documentId(migrationAfter)}, ${progressIds(progressAfter)}`,
				stop: STOP_CLEAN
			},
			{
				name: 'Fixture row byte-identical to the reading after the failed attempt',
				passed:
					fixtureBefore !== undefined &&
					fixtureAfter.length === 1 &&
					fixtureAfter[0] === fixtureBefore,
				ids: fixtureIds(fixtureAfter),
				stop: STOP_CLEAN
			},
			{
				name: 'aiChatThreads row count unchanged',
				passed: run.after.data.threads.length === run.before.data.threads.length,
				ids: `${run.after.data.threads.length} rows`,
				stop: STOP_CLEAN
			},
			{
				name: 'AfterPush log: preview admin seeded, no seeding failure',
				passed: seedSucceeded(run.log),
				stop: STOP_CLEAN
			},
			{
				name: 'Seed documents byte-identical, updatedAt included',
				passed: sameDocuments(
					seedDocuments(run.before.data.seed),
					seedDocuments(run.after.data.seed)
				),
				ids: `${seedDocuments(run.after.data.seed)?.size ?? 0} documents`,
				stop: STOP_CLEAN
			}
		];
	},
	destroyPreconditions: (state: unknown): Line => ({
		name: 'AfterPush settled and RunKey not replaced before destroy',
		passed:
			SETTLED.has(stateStatus(state, 'AfterPush') ?? '') &&
			SETTLED.has(stateStatus(state, 'RunKey') ?? ''),
		ids: `AfterPush ${stateStatus(state, 'AfterPush') ?? 'absent'}, RunKey ${stateStatus(state, 'RunKey') ?? 'absent'}`
	}),
	destroy: (run: DestroyRun): Line[] => {
		const deployments = Array.isArray(run.deployments) ? run.deployments : undefined;
		const remaining = (deployments ?? []).filter(
			(deployment: unknown) =>
				field(deployment, 'reference') === STAGE || field(deployment, 'name') === run.deploymentName
		);
		const left = run.stateFiles.filter(
			(file) => file === `${STACK_NAME}/${STAGE}` || file.startsWith(`${STACK_NAME}/${STAGE}/`)
		);
		return [
			{ name: 'Destroy exited 0', passed: run.exit === 0, ids: `exit ${run.exit ?? 'none'}` },
			{
				name: `Worker ${run.workerName} absent`,
				passed: run.workerStatus === 404,
				ids: `${run.workerName} answered ${run.workerStatus}`,
				stop: STOP_DESTROY
			},
			{
				name: `Convex deployment ${STAGE} absent`,
				passed: deployments !== undefined && remaining.length === 0,
				ids: `${run.deploymentName}${remaining.length > 0 ? ' still listed' : ''}`,
				stop: STOP_DESTROY
			},
			{
				name: `No ${STACK_NAME}/${STAGE} state left`,
				passed: left.length === 0,
				ids: left.join(' ') || 'none',
				stop: STOP_DESTROY
			}
		];
	}
};

interface Context {
	readonly env: NodeJS.ProcessEnv;
	readonly dir: string;
	readonly phase: Phase;
	readonly sha: string;
	readonly workerName: string;
	readonly origin: string;
	readonly stop: AbortController;
}

function checkpoint(ctx: Context): void {
	if (ctx.stop.signal.aborted) throw new Error('The phase stopped after a signal.');
}

interface ReadKey {
	readonly id: number;
	readonly name: string;
	readonly value: string;
	readonly expiresAt: number;
}

function report(ctx: Context, lines: readonly Line[]): boolean {
	for (const { name, passed, ids, stop } of lines) {
		console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}${ids ? `: ${ids}` : ''}`);
		if (!passed && stop) console.log(`STOP  ${stop}`);
	}
	appendFileSync(
		path.join(ctx.dir, 'verdicts.jsonl'),
		lines.map((line) => `${JSON.stringify({ phase: ctx.phase, ...line })}\n`).join(''),
		{ mode: 0o600 }
	);
	return lines.every((line) => line.passed);
}

const privateFile = (ctx: Context, name: string) => path.join(ctx.dir, `${ctx.phase}-${name}`);

function observe(ctx: Context, name: string, value: unknown): void {
	writeFileSync(privateFile(ctx, `${name}.json`), JSON.stringify(value, null, 2), { mode: 0o600 });
}

export class NoAnswer extends Error {
	override readonly name = 'NoAnswer';
}

export async function request(
	url: string,
	init: RequestInit,
	service: string,
	timeoutMs = REQUEST_TIMEOUT_MS
): Promise<Response> {
	try {
		return await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
	} catch {
		throw new NoAnswer(`${service} did not answer.`);
	}
}

async function fetchJson(
	url: string,
	init: RequestInit,
	service: string,
	timeoutMs = REQUEST_TIMEOUT_MS
): Promise<unknown> {
	const response = await request(url, init, service, timeoutMs);
	if (!response.ok) {
		await response.body?.cancel();
		throw new Error(`${service} answered ${response.status}.`);
	}
	const text = await response.text();
	try {
		return text === '' ? null : JSON.parse(text);
	} catch {
		throw new Error(`${service} answered ${response.status} without JSON.`);
	}
}

const bearer = (env: NodeJS.ProcessEnv, name: string) => ({
	authorization: `Bearer ${required(env, name)}`
});

const convexPost = (
	ctx: Context,
	deployment: string,
	action: string,
	body: unknown,
	timeoutMs?: number
) =>
	fetchJson(
		`${CONVEX_API}/deployments/${deployment}/${action}`,
		{
			method: 'POST',
			headers: { ...bearer(ctx.env, 'CONVEX_ACCESS_TOKEN'), 'content-type': 'application/json' },
			body: JSON.stringify(body)
		},
		'Convex',
		timeoutMs
	);

const listKeys = async (ctx: Context, deployment: string, timeoutMs?: number) =>
	listedKeys(
		await fetchJson(
			`${CONVEX_API}/deployments/${deployment}/list_deploy_keys`,
			{ headers: bearer(ctx.env, 'CONVEX_ACCESS_TOKEN') },
			'Convex',
			timeoutMs
		)
	);

const workerApi = (ctx: Context) =>
	`${CLOUDFLARE_API}/accounts/${required(ctx.env, 'CLOUDFLARE_ACCOUNT_ID')}/workers/scripts/${ctx.workerName}`;

const cloudflare = (ctx: Context, url: string) =>
	fetchJson(url, { headers: bearer(ctx.env, 'CLOUDFLARE_API_TOKEN') }, 'Cloudflare');

async function readWorker(ctx: Context): Promise<WorkerReading> {
	const latest = latestDeployment(await cloudflare(ctx, `${workerApi(ctx)}/deployments`));
	if (latest === undefined) throw new Error(`Cloudflare lists no deployment of ${ctx.workerName}.`);
	const versions = new Set<string>();
	for (let page = 1; page <= VERSION_PAGES; page++) {
		const { ids, total } = versionPage(
			await cloudflare(ctx, `${workerApi(ctx)}/versions?page=${page}`)
		);
		const known = versions.size;
		for (const id of ids) versions.add(id);
		if (versions.size === known || (total !== undefined && versions.size >= total))
			return { ...latest, versions: [...versions].sort() };
	}
	throw new Error(`${ctx.workerName} lists more versions than the rehearsal reads.`);
}

async function servedField(origin: string, pathname: string, key: string): Promise<string | null> {
	try {
		const response = await fetch(new URL(pathname, origin).href, {
			headers: { 'cache-control': 'no-cache' },
			redirect: 'manual',
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
		});
		if (!response.ok) {
			await response.body?.cancel();
			return null;
		}
		const value = field(await response.json(), key);
		return typeof value === 'string' ? value : null;
	} catch {
		return null;
	}
}

const readServed = async (ctx: Context): Promise<Served> => ({
	versionId: await servedField(ctx.origin, '/.well-known/e2e-config.json', 'versionId'),
	sha: await servedField(ctx.origin, '/_app/version.json', 'version')
});

async function spawnLogged(
	ctx: Context,
	name: string,
	command: readonly string[],
	cwd: string,
	env: NodeJS.ProcessEnv
): Promise<number> {
	checkpoint(ctx);
	const fd = openSync(privateFile(ctx, `${name}.log`), 'a', 0o600);
	try {
		return await Bun.spawn([...command], { cwd, env, stdin: 'ignore', stdout: fd, stderr: fd })
			.exited;
	} finally {
		closeSync(fd);
	}
}

export async function untilDeadline(
	child: { readonly exited: Promise<number>; readonly kill: () => void },
	deadline?: number
): Promise<number> {
	if (deadline === undefined) return child.exited;
	const timer = setTimeout(() => child.kill(), Math.max(0, deadline - Date.now()));
	try {
		return await child.exited;
	} finally {
		clearTimeout(timer);
	}
}

async function capture(
	ctx: Context,
	name: string,
	command: readonly string[],
	cwd: string,
	env: NodeJS.ProcessEnv,
	deadline?: number
): Promise<{ readonly code: number; readonly stdout: string }> {
	checkpoint(ctx);
	const fd = openSync(privateFile(ctx, `${name}.err`), 'a', 0o600);
	try {
		const child = Bun.spawn([...command], {
			cwd,
			env,
			stdin: 'ignore',
			stdout: 'pipe',
			stderr: fd
		});
		const [stdout, code] = await Promise.all([
			new Response(child.stdout).text(),
			untilDeadline(child, deadline)
		]);
		return { code, stdout };
	} finally {
		closeSync(fd);
	}
}

const alchemyEnv = (ctx: Context) => ({ ...ctx.env, ...ENTRY_ENV, ...STATE_READ_ENV });

async function readState(ctx: Context, label: string): Promise<unknown> {
	const { code, stdout } = await capture(
		ctx,
		`${label}-state`,
		[...ALCHEMY_CLI, 'state', 'read', '--recursive', `${STACK_NAME}/${STAGE}`],
		INFRA_ROOT,
		alchemyEnv(ctx)
	);
	writeFileSync(privateFile(ctx, `${label}-state.json`), stdout, { mode: 0o600 });
	if (code !== 0) throw new Error(`alchemy state read exited with ${code}.`);
	return stateJson(`${STACK_NAME}/${STAGE}`, stdout);
}

async function stateFiles(ctx: Context): Promise<readonly string[]> {
	const list = async (args: readonly string[]) => {
		const { code, stdout } = await capture(
			ctx,
			'state-list',
			[...ALCHEMY_CLI, 'state', 'ls', ...args],
			INFRA_ROOT,
			alchemyEnv(ctx)
		);
		if (code !== 0) throw new Error(`alchemy state ls exited with ${code}.`);
		return documentLines(stdout);
	};
	return (await list([])).includes(`${STACK_NAME}/`) ? list([STACK_NAME]) : [];
}

async function snapshot(ctx: Context, label: string): Promise<Snapshot> {
	const state = await readState(ctx, label);
	const taken = { worker: await readWorker(ctx), served: await readServed(ctx), state };
	observe(ctx, `${label}-snapshot`, { worker: taken.worker, served: taken.served });
	return taken;
}

async function checkoutClean(): Promise<boolean> {
	const child = Bun.spawn(['git', 'status', '--porcelain', '--untracked-files=no'], {
		cwd: REPO_ROOT,
		stdin: 'ignore',
		stdout: 'pipe',
		stderr: 'ignore'
	});
	const [stdout, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
	return code === 0 && stdout.trim() === '';
}

const runDeploy = (ctx: Context, name: string) =>
	spawnLogged(
		ctx,
		name,
		[process.execPath, path.join(INFRA_ROOT, 'deploy.ts'), '--stage', STAGE],
		REPO_ROOT,
		ctx.env
	);

const runProbe = (ctx: Context) =>
	spawnLogged(
		ctx,
		'probe',
		[process.execPath, path.join(INFRA_ROOT, 'probe.ts'), '--stage', STAGE, '--sha', ctx.sha],
		REPO_ROOT,
		ctx.env
	);

const readLog = (ctx: Context, name: string) => {
	try {
		return readFileSync(privateFile(ctx, `${name}.log`), 'utf8');
	} catch {
		return null;
	}
};

export type CreateOutcome = 'answered' | 'no answer';

export const createOutcome = (creating: Promise<unknown>): Promise<CreateOutcome> =>
	creating.then(
		() => 'answered',
		(error: unknown) => (error instanceof NoAnswer ? 'no answer' : 'answered')
	);

export async function within<T>(promise: Promise<T>, ms: number): Promise<T | 'pending'> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<'pending'>((resolve) => {
		timer = setTimeout(() => resolve('pending'), ms);
	});
	try {
		return await Promise.race([promise, timeout]);
	} finally {
		clearTimeout(timer);
	}
}

export interface KeyCleanup {
	readonly creating: Promise<CreateOutcome> | undefined;
	readonly remove: () => Promise<unknown>;
	readonly list: () => Promise<readonly ListedKey[]>;
	readonly now: () => number;
	readonly waitMs: number;
}

export async function retireKey(name: string, cleanup: KeyCleanup): Promise<Line> {
	const unconfirmed = (reason: string): Line => ({
		name: 'Read key cleanup unconfirmed',
		passed: false,
		ids: `key ${name}, ${reason}`
	});
	const outcome =
		cleanup.creating === undefined ? 'answered' : await within(cleanup.creating, cleanup.waitMs);
	if (outcome === 'pending')
		return unconfirmed(`create outcome unknown, checked ${iso(cleanup.now())}`);
	await cleanup.remove().catch(() => undefined);
	try {
		const left = findKey(await cleanup.list(), name);
		const confirmed = iso(cleanup.now());
		if (outcome === 'no answer') return unconfirmed(`create outcome unknown, checked ${confirmed}`);
		return {
			name: 'Read key deleted, list_deploy_keys confirms',
			passed: left === undefined,
			ids:
				left === undefined
					? `key ${name}, confirmed ${confirmed}`
					: `key ${left.id} still listed, confirmed ${confirmed}`
		};
	} catch {
		return unconfirmed(`list_deploy_keys did not answer, checked ${iso(cleanup.now())}`);
	}
}

async function withReadKey(
	ctx: Context,
	deployment: string,
	use: (key: ReadKey) => Promise<boolean>
): Promise<boolean> {
	const name = `recovery-read-${ctx.env.GITHUB_RUN_ID ?? 'local'}-${ctx.env.GITHUB_RUN_ATTEMPT ?? '1'}-${ctx.phase}`;
	const expiresAt = Date.now() + READ_KEY_LIFETIME_MS;
	let creating: Promise<CreateOutcome> | undefined;
	let retired: Promise<boolean> | undefined;
	const retire = () =>
		(retired ??= retireKey(name, {
			creating,
			remove: () =>
				convexPost(ctx, deployment, 'delete_deploy_key', { id: name }, RETIRE_TIMEOUT_MS),
			list: () => listKeys(ctx, deployment, RETIRE_TIMEOUT_MS),
			now: () => Date.now(),
			waitMs: CREATE_WAIT_MS
		}).then((line) => report(ctx, [line])));
	const interrupt = (signal: NodeJS.Signals) => {
		if (ctx.stop.signal.aborted) return;
		ctx.stop.abort(signal);
		void retire().then(() => {
			report(ctx, [{ name: `Phase interrupted by ${signal}`, passed: false }]);
			process.exit(1);
		});
	};
	process.on('SIGINT', interrupt);
	process.on('SIGTERM', interrupt);
	try {
		const create = convexPost(ctx, deployment, 'create_deploy_key', {
			name,
			allowedActions: [...READ_KEY_ACTIONS],
			expiresAt
		});
		creating = createOutcome(create);
		const created = await create.catch((error: unknown) => {
			throw new Error(
				`Convex refused a read key with ${READ_KEY_ACTIONS.join(', ')} only (${error instanceof Error ? error.message : 'no answer'}); no broader key was minted.`,
				{ cause: error }
			);
		});
		const createdAt = Date.now();
		const value = field(created, 'deployKey');
		const listed = findKey(await listKeys(ctx, deployment), name);
		if (typeof value !== 'string' || listed === undefined || !dataViewOnly(listed))
			throw new Error(
				`Convex did not store the read key with ${READ_KEY_ACTIONS.join(', ')} alone; the phase deletes it.`
			);
		const key = {
			id: listed.id,
			name: listed.name,
			value,
			expiresAt: listed.expiresAt ?? expiresAt
		};
		report(ctx, [
			{
				name: `Read key minted with ${READ_KEY_ACTIONS.join(', ')} only`,
				passed: true,
				ids: `key ${key.id}, created ${iso(createdAt)}, expiresAt ${iso(key.expiresAt)}`
			}
		]);
		checkpoint(ctx);
		const passed = await use(key);
		return (await retire()) && passed;
	} catch (error) {
		await retire();
		throw error;
	} finally {
		process.off('SIGINT', interrupt);
		process.off('SIGTERM', interrupt);
	}
}

async function readTable(
	ctx: Context,
	key: ReadKey,
	table: string,
	component?: string,
	deadline?: number
): Promise<readonly string[]> {
	const { code, stdout } = await capture(
		ctx,
		'convex-data',
		[
			process.execPath,
			'x',
			'convex',
			'data',
			table,
			'--format',
			'jsonLines',
			'--order',
			'asc',
			'--limit',
			String(ROW_LIMIT),
			...(component === undefined ? [] : ['--component', component])
		],
		WEB_ROOT,
		{
			...ctx.env,
			...ENTRY_ENV,
			...blankCredentials(),
			AUTH_E2E_TEST_SECRET: '',
			CONVEX_DEPLOY_KEY: key.value
		},
		deadline
	);
	if (code !== 0)
		throw new Error(
			`convex data ${table} exited with ${code}${Date.now() >= key.expiresAt ? '; the read key has expired' : ''}.`
		);
	const lines = documentLines(stdout);
	if (lines.length >= ROW_LIMIT) throw new Error(`${table} holds ${ROW_LIMIT} rows or more.`);
	return lines;
}

async function readData(
	ctx: Context,
	key: ReadKey,
	label: string,
	withSeed: boolean
): Promise<DataReading> {
	const data: DataReading = {
		threads: await readTable(ctx, key, 'aiChatThreads'),
		migration: await readTable(ctx, key, 'aiChatHistoryMigration'),
		...(withSeed && {
			seed: {
				users: await readTable(ctx, key, 'user', 'betterAuth'),
				accounts: await readTable(ctx, key, 'account', 'betterAuth'),
				preferences: await readTable(ctx, key, 'adminNotificationPreferences')
			}
		})
	};
	observe(ctx, `${label}-data`, {
		threads: data.threads.length,
		fixture: fixtureRows(data.threads),
		migration: data.migration,
		seed: data.seed === undefined ? null : Object.fromEntries(seedDocuments(data.seed) ?? [])
	});
	return data;
}

async function plantFixture(ctx: Context, convexUrl: string): Promise<string> {
	checkpoint(ctx);
	const secret = required(ctx.env, 'AUTH_E2E_TEST_SECRET');
	const fixtureToken = `e2e-fixture-${randomUUID()}`;
	const now = Date.now();
	const seed = makeFunctionReference<'mutation'>('tests:seedAiChatHistoryRows');
	try {
		const ids: unknown = await new ConvexHttpClient(convexUrl, { logger: false }).mutation(seed, {
			secret,
			fixtureToken,
			userId: `${fixtureToken}-user`,
			rows: [{ threadId: `${fixtureToken}-run5`, createdAt: now, lastMessageAt: now }]
		});
		if (!Array.isArray(ids) || ids.length !== 1 || typeof ids[0] !== 'string')
			throw new Error('tests:seedAiChatHistoryRows returned no single id.');
		return ids[0];
	} catch (error) {
		appendFileSync(privateFile(ctx, 'fixture.err'), `${String(error)}\n`, { mode: 0o600 });
		throw new Error('tests:seedAiChatHistoryRows failed.', { cause: error });
	}
}

async function settle(ctx: Context, key: ReadKey): Promise<boolean> {
	const deadline = Date.now() + SETTLE_DEADLINE_MS;
	while (Date.now() < deadline) {
		const migration = await readTable(
			ctx,
			key,
			'aiChatHistoryMigration',
			undefined,
			deadline
		).catch((error: unknown) => {
			if (Date.now() >= deadline) return undefined;
			throw error;
		});
		if (migration === undefined) return false;
		if (settledInTime(migration, Date.now(), deadline)) return true;
		if (Date.now() + SETTLE_INTERVAL_MS > deadline) return false;
		await Bun.sleep(SETTLE_INTERVAL_MS);
	}
	return false;
}

async function plantedDeploy(ctx: Context): Promise<number> {
	const file = path.join(REPO_ROOT, MIGRATION_GATE);
	const original = readFileSync(file, 'utf8');
	writeFileSync(file, plantFailure(original));
	try {
		return await runDeploy(ctx, 'deploy');
	} finally {
		writeFileSync(file, original);
	}
}

const phases: Record<Phase, (ctx: Context) => Promise<boolean>> = {
	baseline: async (ctx) => {
		const exit = await runDeploy(ctx, 'deploy');
		const probeExit = exit === 0 ? await runProbe(ctx) : null;
		if (!report(ctx, checks.deployed(exit, probeExit))) return false;
		const taken = await snapshot(ctx, 'deployed');
		const backend = backendOf(taken.state);
		const keys = await listKeys(ctx, backend.name);
		return withReadKey(ctx, backend.name, async (key) => {
			const before = await readData(ctx, key, 'before', false);
			if (!report(ctx, [checks.noFixture(before.threads)])) return false;
			const fixtureId = await plantFixture(ctx, backend.url);
			const after = await readData(ctx, key, 'after', true);
			return report(
				ctx,
				checks.baseline({ sha: ctx.sha, snapshot: taken, keys, before, after, fixtureId })
			);
		});
	},
	fail: async (ctx) => {
		const before = await snapshot(ctx, 'before');
		const backend = backendOf(before.state);
		return withReadKey(ctx, backend.name, async (key) => {
			const data = await readData(ctx, key, 'before', false);
			if (!report(ctx, checks.failPreconditions(ctx.sha, before, data, await checkoutClean())))
				return false;
			const exit = await plantedDeploy(ctx);
			const after = await snapshot(ctx, 'after');
			if (!report(ctx, checks.failAttempt({ exit, log: readLog(ctx, 'deploy'), before, after })))
				return false;
			if (!(await settle(ctx, key))) return report(ctx, [checks.unsettled()]);
			return report(ctx, checks.failSettled(data, await readData(ctx, key, 'settled', false)));
		});
	},
	clean: async (ctx) => {
		const before = await snapshot(ctx, 'before');
		if (!report(ctx, [checks.expiry(before.state, Date.now())])) return false;
		const backend = backendOf(before.state);
		return withReadKey(ctx, backend.name, async (key) => {
			const data = await readData(ctx, key, 'before', true);
			if (!report(ctx, checks.cleanPreconditions(data, await checkoutClean()))) return false;
			const exit = await runDeploy(ctx, 'deploy');
			const probeExit = exit === 0 ? await runProbe(ctx) : null;
			const after = await snapshot(ctx, 'after');
			return report(
				ctx,
				checks.clean({
					sha: ctx.sha,
					exit,
					probeExit,
					log: readLog(ctx, 'deploy'),
					before: { ...before, data },
					after: { ...after, data: await readData(ctx, key, 'after', true) },
					keys: await listKeys(ctx, backend.name)
				})
			);
		});
	},
	destroy: async (ctx) => {
		const state = await readState(ctx, 'before');
		if (!report(ctx, [checks.destroyPreconditions(state)])) return false;
		const backend = backendOf(state);
		const exit = await spawnLogged(
			ctx,
			'destroy',
			[process.execPath, 'run', 'destroy', '--stage', STAGE],
			INFRA_ROOT,
			ctx.env
		);
		const worker = await request(
			workerApi(ctx),
			{ headers: bearer(ctx.env, 'CLOUDFLARE_API_TOKEN') },
			'Cloudflare'
		);
		await worker.body?.cancel();
		return report(
			ctx,
			checks.destroy({
				exit,
				workerStatus: worker.status,
				workerName: ctx.workerName,
				deployments: await fetchJson(
					`${CONVEX_API}/projects/${required(ctx.env, 'CONVEX_PROJECT_ID')}/list_deployments`,
					{ headers: bearer(ctx.env, 'CONVEX_ACCESS_TOKEN') },
					'Convex'
				),
				deploymentName: backend.name,
				stateFiles: await stateFiles(ctx)
			})
		);
	}
};

const isPhase = (name: string): name is Phase => PHASES.some((phase) => phase === name);

async function main(args: readonly string[], env: NodeJS.ProcessEnv): Promise<number> {
	const { positionals, values } = parseArgs({
		args: [...args],
		options: { dir: { type: 'string' }, stage: { type: 'string' }, sha: { type: 'string' } },
		strict: true,
		allowPositionals: true
	});
	const phase = positionals[0] ?? '';
	if (!isPhase(phase)) throw new Error(`Pass one of ${PHASES.join(', ')}.`);
	if (values.stage !== STAGE)
		throw new Error(`The recovery rehearsal runs on stage ${STAGE} only.`);
	if (!values.dir) throw new Error('--dir is required.');
	if (!/^[0-9a-f]{40}$/.test(values.sha ?? '')) throw new Error('--sha must be a full commit SHA.');
	const worker = cloudflareWorker(resolveStage(STAGE, env, (_kind, platformUrl) => platformUrl));
	const ctx: Context = {
		env,
		dir: values.dir,
		phase,
		sha: values.sha ?? '',
		workerName: worker.workerName,
		origin: worker.platformUrl,
		stop: new AbortController()
	};
	const accounts = await fetchJson(
		`${CLOUDFLARE_API}/accounts`,
		{ headers: bearer(env, 'CLOUDFLARE_API_TOKEN') },
		'Cloudflare'
	);
	if (!report(ctx, [oneAccount(accounts, required(env, 'CLOUDFLARE_ACCOUNT_ID'))])) return 1;
	return (await phases[phase](ctx)) ? 0 : 1;
}

if (import.meta.main) {
	process.exitCode = await main(process.argv.slice(2), process.env).catch((error: unknown) => {
		console.log(`FAIL  ${error instanceof Error ? error.message : String(error)}`);
		return 1;
	});
}
