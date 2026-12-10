import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'bun:test';
import { REPO_ROOT } from './app.ts';
import {
	MIGRATION_GATE,
	checks,
	createOutcome,
	dataViewOnly,
	EXPIRY_MARGIN_MS,
	findKey,
	latestDeployment,
	listedKeys,
	NoAnswer,
	PLANTED_FAILURE,
	plantFailure,
	request,
	retireKey,
	runKeyGenerations,
	settledInTime,
	START_NOT_RUNNING,
	untilDeadline,
	versionPage,
	within,
	type DataReading,
	type Line,
	type ListedKey,
	type Snapshot
} from './recovery.ts';

const DASH = String.fromCodePoint(0x2014);
const SHA = 'c'.repeat(40);
const TOKEN = 'e2e-fixture-0f3a7c52-9e1d-4b8a-a6c4-2d5e8f1b9a07';
const RUN_KEY_ACTIONS = [
	'deployment:functions:runInternalMutations',
	'deployment:functions:runInternalQueries',
	'deployment:env:view'
];

const PRETTY_LINES = `
import { prettyLine } from './node_modules/alchemy/src/Util/ConsoleSink.ts';
for (const [resource, text, level] of JSON.parse(await Bun.stdin.text()))
	console.log(prettyLine({ date: new Date(0), level, text, resource, colors: true }));
`;

const alchemyLines = (lines: ReadonlyArray<readonly [string, string, string?]>) =>
	Bun.spawnSync([process.execPath, '-e', PRETTY_LINES], {
		cwd: import.meta.dirname,
		stdin: Buffer.from(
			JSON.stringify(lines.map(([fqn, text, level]) => [fqn, text, level ?? 'Info']))
		)
	}).stdout.toString();

const convexValue = (value: unknown): string =>
	typeof value === 'string' ? JSON.stringify(value) : String(value);

const convexLine = (document: Record<string, unknown>) =>
	`{ ${Object.entries(document)
		.map(([key, value]) => `"${key}": ${convexValue(value)}`)
		.join(', ')} }`;

const thread = (id: string, threadId: string, at: number) =>
	convexLine({
		_creationTime: at + 0.5,
		_id: id,
		createdAt: at,
		lastMessageAt: at,
		sidebarActivityAt: at,
		threadId,
		userId: `${threadId}-user`
	});

const FIXTURE = thread('k57fixture', `${TOKEN}-run5`, 1_765_254_400_000);
const OTHERS = [
	thread('k57a', 'thread-a', 1_765_000_000_000),
	thread('k57b', 'thread-b', 1_765_100_000_000)
];

const migration = (status: string, processed: number, id = 'k58migration') =>
	convexLine({
		_creationTime: 1_765_254_500_000.25,
		_id: id,
		cursor: 'cursor-1',
		processed,
		status,
		version: 1
	});

const USER = convexLine({
	_creationTime: 1_765_000_000_000.5,
	_id: 'k1admin',
	createdAt: 1_765_000_000_000,
	email: 'admin@preview.dev',
	emailVerified: true,
	name: 'Preview Admin',
	role: 'admin',
	updatedAt: 1_765_000_000_000
});
const ACCOUNT = convexLine({
	_creationTime: 1_765_000_000_001.5,
	_id: 'k2account',
	accountId: 'k1admin',
	createdAt: 1_765_000_000_001,
	password: 'scrypt-hash',
	providerId: 'credential',
	updatedAt: 1_765_000_000_001,
	userId: 'k1admin'
});
const preference = (updatedAt: number) =>
	convexLine({
		_creationTime: 1_765_000_000_002.5,
		_id: 'k3preference',
		createdAt: 1_765_000_000_002,
		email: 'admin@preview.dev',
		isAdminUser: true,
		notifyCancellations: false,
		notifyNewCustomers: false,
		notifyNewSignups: false,
		notifyNewSupportTickets: false,
		notifyUserReplies: false,
		updatedAt,
		userId: 'k1admin'
	});
const STRANGER = convexLine({
	_creationTime: 1_765_000_000_003.5,
	_id: 'k1other',
	createdAt: 1_765_000_000_003,
	email: 'someone@example.com',
	emailVerified: true,
	name: 'Someone',
	updatedAt: 1_765_000_000_003
});

const data = (overrides: Partial<DataReading> = {}): DataReading => ({
	threads: [...OTHERS, FIXTURE],
	migration: [migration('complete', 3)],
	seed: {
		users: [STRANGER, USER],
		accounts: [ACCOUNT],
		preferences: [preference(1_765_000_000_002)]
	},
	...overrides
});

const resource = (fqn: string, status: string, attr: unknown, extra: object = {}) => ({
	kind: 'resource',
	resourceType: fqn === 'RunKey' ? 'Convex.DeployKey' : 'Command.Exec',
	fqn,
	logicalId: fqn,
	instanceId: `${fqn}-instance`,
	providerVersion: 0,
	status,
	downstream: [],
	bindings: [],
	props: {},
	attr,
	...extra
});

const keyAttr = (keyId: number, expiresAt: number) => ({
	keyId,
	name: `release-${keyId}-1`,
	deploymentName: 'happy-otter-123',
	teamId: 7,
	value: { __redacted__: '<redacted>' },
	allowedActions: RUN_KEY_ACTIONS,
	expiresAt
});

const BASELINE_KEY = 501;
const FAILED_KEY = 502;
const CLEAN_KEY = 503;
const FAILED_EXPIRY = 1_765_270_000_000;

const stageState = (resources: Record<string, unknown>) =>
	Object.fromEntries(
		Object.entries(resources).map(([fqn, value]) => [`SaasStarter/shadow/${fqn}`, value])
	);

const WEB = resource('Web', 'updated', {
	versionId: 'v-1',
	url: 'https://saas-starter-shadow.zone.workers.dev'
});
const BACKEND = resource('Backend', 'created', {
	deploymentName: 'happy-otter-123',
	url: 'https://happy-otter-123.convex.cloud'
});

const baselineState = stageState({
	Backend: BACKEND,
	RunKey: resource('RunKey', 'created', keyAttr(BASELINE_KEY, FAILED_EXPIRY - 3_600_000)),
	AfterPush: resource('AfterPush', 'updated', { hash: { input: undefined } }),
	Web: WEB
});

const failedState = stageState({
	Backend: BACKEND,
	RunKey: resource('RunKey', 'replaced', keyAttr(FAILED_KEY, FAILED_EXPIRY), {
		old: resource('RunKey', 'created', keyAttr(BASELINE_KEY, FAILED_EXPIRY - 3_600_000)),
		deleteFirst: false
	}),
	AfterPush: resource('AfterPush', 'updating', undefined, {
		old: { props: {}, bindings: [], attr: { hash: { input: undefined } } }
	}),
	Web: WEB
});

const cleanState = stageState({
	Backend: BACKEND,
	RunKey: resource('RunKey', 'created', keyAttr(CLEAN_KEY, FAILED_EXPIRY + 7_200_000)),
	AfterPush: resource('AfterPush', 'updated', { hash: { input: undefined } }),
	Web: resource('Web', 'updated', { versionId: 'v-2' })
});

const WORKER = {
	deployment: 'd-1',
	traffic: ['v-1@100'],
	versions: ['v-0', 'v-1']
};

const snapshot = (state: unknown, overrides: Partial<Snapshot> = {}): Snapshot => ({
	worker: WORKER,
	served: { versionId: 'v-1', sha: SHA },
	state,
	...overrides
});

const listed = (id: number, name: string, allowedActions: readonly string[], creationTime = 1) => ({
	id,
	name,
	creationTime,
	lastUsedTime: null,
	expiresAt: FAILED_EXPIRY,
	creator: 99,
	managedBy: null,
	allowedActions
});

const failing = (lines: readonly Line[]) =>
	lines.filter((line) => !line.passed).map((line) => line.name);

const FAILED_LOG = alchemyLines([
	['AfterPush', 'updating'],
	['AfterPush', 'Seeding preview admin user...'],
	['AfterPush', '\u001b[32m=== Preview Admin Seeded ===\u001b[0m'],
	['AfterPush', `[configuration] ${PLANTED_FAILURE}`],
	[
		'AfterPush',
		`fail ${DASH} CommandError: bun apps/web/scripts/release/after-push.ts exited with 1 (41s)`,
		'Error'
	]
]);

interface Reply {
	readonly ok: boolean;
	readonly exitCode: number;
	readonly kind?: 'non_zero_exit';
	readonly stdout: string;
	readonly stderr: string;
	readonly description: string;
	readonly diagnostic: string;
}

const reply = (stdout: string, exitCode = 0): Reply => ({
	ok: exitCode === 0,
	exitCode,
	...(exitCode !== 0 && { kind: 'non_zero_exit' }),
	stdout,
	stderr: '',
	description: 'bunx convex',
	diagnostic: ''
});

const SITE = 'https://saas-starter-shadow.zone.workers.dev';
const KEYED = { kind: 'hosted', deployKey: 'run-key', deployment: { kind: 'keyed' } } as const;

type Execution = {
	readonly signal: undefined;
	readonly run: (spec: { readonly args?: readonly string[] }) => Promise<Reply>;
};

type PreviewGate = (target: typeof KEYED, site: string, execution: Execution) => Promise<void>;

async function seedLog(seeded: boolean): Promise<string> {
	const { checkPreviewEnv }: { checkPreviewEnv: PreviewGate } = await import(
		path.join(REPO_ROOT, 'apps/web/scripts/release/convex-env.ts')
	);
	const { getRequiredVarNames }: { getRequiredVarNames: () => readonly string[] } = await import(
		path.join(REPO_ROOT, 'apps/web/scripts/validate-convex-env.ts')
	);
	const values = {
		...Object.fromEntries(getRequiredVarNames().map((name) => [name, 'synthetic'])),
		SITE_URL: SITE,
		CAPABILITY_PROFILE: 'preview',
		AUTH_EMAIL: 'admin@example.com',
		EMAIL_ASSET_URL: 'https://assets.example.com',
		RESEND_API_KEY: 'synthetic',
		OPENROUTER_API_KEY: 'synthetic',
		AUTUMN_SECRET_KEY: 'synthetic'
	};
	const envList = Object.entries(values)
		.map(([name, value]) => `${name}=${value}`)
		.join('\n');
	const printed: string[] = [];
	const { log, warn } = console;
	console.log = (line: unknown) => printed.push(String(line));
	console.warn = (line: unknown) => printed.push(String(line));
	try {
		await checkPreviewEnv(KEYED, SITE, {
			signal: undefined,
			run: async (spec) =>
				spec.args?.includes('previewDev:ensurePreviewAdmin')
					? reply(seeded ? '{"created":false,"skipped":true}' : '', seeded ? 0 : 1)
					: reply(envList)
		});
	} finally {
		console.log = log;
		console.warn = warn;
	}
	return alchemyLines([
		['AfterPush', 'updating'],
		...printed.map((text) => ['AfterPush', text] as const),
		['AfterPush', 'AI history activity migration complete (3 rows)'],
		['AfterPush', 'updated (52s)']
	]);
}

const SEEDED_LOG = await seedLog(true);
const SEED_FAILED_LOG = await seedLog(false);

type Gate = (target: typeof KEYED, execution: Execution) => Promise<void>;

async function runPlantedGate(
	status: string,
	gate: 'prepareAiChatHistory' | 'prepareOrganizations' = 'prepareAiChatHistory'
) {
	const file = path.join(
		REPO_ROOT,
		path.dirname(MIGRATION_GATE),
		`.recovery-plant-${randomUUID()}.ts`
	);
	writeFileSync(file, plantFailure(readFileSync(path.join(REPO_ROOT, MIGRATION_GATE), 'utf8')));
	try {
		const gates: Record<typeof gate, Gate> = await import(file);
		const calls: string[][] = [];
		const outcome = await gates[gate](KEYED, {
			signal: undefined,
			run: async (spec) => {
				calls.push([...(spec.args ?? [])]);
				return reply(JSON.stringify({ version: 1, status, processed: 0 }));
			}
		}).catch((error: unknown) => error);
		return { calls, outcome };
	} finally {
		rmSync(file, { force: true });
	}
}

describe('the planted AI history gate', () => {
	it('restarts the migration, requires running and fails before the next poll', async () => {
		const { calls, outcome } = await runPlantedGate('running');
		expect(calls).toEqual([
			['convex', 'run', 'aiChat/activityMigration:start', '{"restart":true}']
		]);
		expect(outcome).toMatchObject({
			name: 'DeploymentError',
			code: 'configuration',
			message: PLANTED_FAILURE
		});
	});

	it('leaves the organization gate unplanted', async () => {
		const { calls, outcome } = await runPlantedGate('complete', 'prepareOrganizations');
		expect(calls).toEqual([['convex', 'run', 'organizations/provisioningMigration:start']]);
		expect(outcome).toBeUndefined();
	});

	it('fails with its own message when start does not reply running', async () => {
		const { calls, outcome } = await runPlantedGate('complete');
		expect(calls).toHaveLength(1);
		expect(outcome).toMatchObject({ name: 'DeploymentError', message: START_NOT_RUNNING });
	});

	it('refuses a gate that no longer matches the edit', () => {
		const source = readFileSync(path.join(REPO_ROOT, MIGRATION_GATE), 'utf8');
		expect(() => plantFailure(source.replace("'start' : 'status'", "'begin' : 'status'"))).toThrow(
			'no longer matches the plant: anchor 1 occurs 0 times'
		);
		expect(() => plantFailure(source.replace("progress.status === 'complete'", 'done'))).toThrow(
			'anchor 2 occurs 0 times'
		);
		expect(() => plantFailure(plantFailure(source))).toThrow('no longer matches the plant');
	});
});

describe('the read key', () => {
	const NAME = 'recovery-read-9001-1-fail';

	it('accepts a stored key whose actions are deployment:data:view alone', () => {
		const keys = listedKeys([
			listed(501, 'release-9000-1', RUN_KEY_ACTIONS),
			listed(601, NAME, ['deployment:data:view'])
		]);
		expect(findKey(keys, NAME)?.id).toBe(601);
		expect(dataViewOnly(findKey(keys, NAME))).toBe(true);
	});

	it('takes the newest key Convex renamed after a repeated name', () => {
		const keys = listedKeys([
			listed(601, NAME, ['deployment:data:view'], 1),
			listed(602, `${NAME} (3f0c2d9e-1111-4222-8333-944455556666)`, ['deployment:data:view'], 2)
		]);
		expect(findKey(keys, NAME)?.id).toBe(602);
	});

	it('rejects a key with any further action, an unrestricted key and a missing key', () => {
		const keys = listedKeys([
			listed(601, 'wider', ['deployment:data:view', 'deployment:data:write']),
			listed(602, 'unrestricted', [
				'deployment:deploy',
				'deployment:data:view',
				...RUN_KEY_ACTIONS
			]),
			listed(603, 'other', ['deployment:env:view'])
		]);
		expect(dataViewOnly(findKey(keys, 'wider'))).toBe(false);
		expect(dataViewOnly(findKey(keys, 'unrestricted'))).toBe(false);
		expect(dataViewOnly(findKey(keys, 'other'))).toBe(false);
		expect(dataViewOnly(findKey(keys, NAME))).toBe(false);
	});
});

describe('the Worker reading', () => {
	it('picks the newest deployment and its traffic from the Cloudflare envelope', () => {
		expect(
			latestDeployment({
				success: true,
				errors: [],
				messages: [],
				result: {
					deployments: [
						{
							id: 'd-1',
							created_on: '2026-12-09T08:00:00.000000Z',
							source: 'api',
							strategy: 'percentage',
							versions: [{ version_id: 'v-1', percentage: 100 }]
						},
						{
							id: 'd-2',
							created_on: '2026-12-09T09:00:00.000000Z',
							source: 'api',
							strategy: 'percentage',
							versions: [
								{ version_id: 'v-3', percentage: 10 },
								{ version_id: 'v-2', percentage: 90 }
							],
							annotations: { 'workers/triggered_by': 'upload' }
						}
					]
				}
			})
		).toEqual({ deployment: 'd-2', traffic: ['v-2@90', 'v-3@10'] });
	});

	it('reads version ids and the total from a versions page', () => {
		expect(
			versionPage({
				success: true,
				result: {
					items: [
						{
							id: 'v-2',
							number: 2,
							metadata: { created_on: '2026-12-09T09:00:00Z', source: 'api' }
						},
						{
							id: 'v-1',
							number: 1,
							metadata: { created_on: '2026-12-09T08:00:00Z', source: 'api' }
						}
					]
				},
				result_info: { page: 1, per_page: 10, count: 2, total_count: 2 }
			})
		).toEqual({ ids: ['v-2', 'v-1'], total: 2 });
	});
});

describe('the failed attempt', () => {
	const before = snapshot(baselineState);

	it('passes when AfterPush failed with the plant and the Worker kept serving the old version', () => {
		expect(
			failing(
				checks.failAttempt({ exit: 1, log: FAILED_LOG, before, after: snapshot(failedState) })
			)
		).toEqual([]);
	});

	it('stops when a new version is served or uploaded', () => {
		const lines = checks.failAttempt({
			exit: 1,
			log: FAILED_LOG,
			before,
			after: snapshot(failedState, {
				worker: { deployment: 'd-2', traffic: ['v-2@100'], versions: ['v-0', 'v-1', 'v-2'] },
				served: { versionId: 'v-2', sha: SHA }
			})
		});
		expect(failing(lines)).toEqual([
			'Latest Worker deployment unchanged',
			'No new Worker version',
			'Served versionId and SHA unchanged'
		]);
		expect(lines.filter((line) => !line.passed).every((line) => line.stop !== undefined)).toBe(
			true
		);
		const uploaded = checks.failAttempt({
			exit: 1,
			log: FAILED_LOG,
			before,
			after: snapshot(failedState, { worker: { ...WORKER, versions: ['v-0', 'v-1', 'v-2'] } })
		});
		expect(failing(uploaded)).toEqual(['No new Worker version']);
	});

	it('claims nothing when start did not reply running', () => {
		const log = alchemyLines([
			['AfterPush', `[configuration] ${START_NOT_RUNNING}`],
			['AfterPush', `fail ${DASH} CommandError (12s)`, 'Error']
		]);
		const lines = checks.failAttempt({ exit: 1, log, before, after: snapshot(failedState) });
		expect(failing(lines)).toEqual([
			'AfterPush failed with the planted message after start replied running'
		]);
		expect(lines.find((line) => !line.passed)?.stop).toContain('started no work');
	});

	it('records the failed attempt key from state', () => {
		const line = checks
			.failAttempt({ exit: 1, log: FAILED_LOG, before, after: snapshot(failedState) })
			.find((entry) => entry.name.startsWith('RunKey'));
		expect(line?.ids).toBe(`key ${FAILED_KEY}, expiresAt ${new Date(FAILED_EXPIRY).toISOString()}`);
		expect(runKeyGenerations(failedState).map((generation) => generation.keyId)).toEqual([
			FAILED_KEY,
			BASELINE_KEY
		]);
	});
});

describe('the settled migration', () => {
	const settled = (processed: number, overrides: Partial<DataReading> = {}) =>
		data({ migration: [migration('complete', processed)], ...overrides });

	it('passes when processed is N + 1 and the fixture row kept every byte', () => {
		expect(failing(checks.failSettled(data(), settled(3)))).toEqual([]);
	});

	it('fails when processed misses the fixture row or counts one more', () => {
		expect(failing(checks.failSettled(data(), settled(2)))).toEqual([
			'Migration processed equals N + 1'
		]);
		expect(failing(checks.failSettled(data(), settled(4)))).toEqual([
			'Migration processed equals N + 1'
		]);
	});

	it('fails when the fixture row changed in one byte', () => {
		const patched = FIXTURE.replace(
			'"sidebarActivityAt": 1765254400000',
			'"sidebarActivityAt": 1765254400001'
		);
		expect(
			failing(checks.failSettled(data(), settled(3, { threads: [...OTHERS, patched] })))
		).toEqual(['Fixture row byte-identical to the baseline reading']);
	});

	it('counts a complete reading only when it returned by the deadline', () => {
		const deadline = 1_765_255_000_000;
		const complete = [migration('complete', 3)];
		expect(settledInTime(complete, deadline, deadline)).toBe(true);
		expect(settledInTime(complete, deadline + 1, deadline)).toBe(false);
		expect(settledInTime([migration('running', 1)], deadline - 1, deadline)).toBe(false);
	});

	it('kills a stalled read at the deadline', async () => {
		const startedAt = Date.now();
		const child = Bun.spawn(['sleep', '30'], { stdin: 'ignore', stdout: 'ignore' });
		const code = await untilDeadline(child, startedAt + 200);
		expect(code).not.toBe(0);
		expect(Date.now() - startedAt).toBeLessThan(5_000);
	});

	it('fails when the settled reading is not complete', () => {
		expect(
			failing(checks.failSettled(data(), settled(1, { migration: [migration('running', 1)] })))
		).toEqual(['Migration complete within 10 minutes', 'Migration processed equals N + 1']);
	});
});

describe('the read key cleanup', () => {
	const NAME = 'recovery-read-9003-1-clean';
	const CONFIRMED = 1_765_260_000_000;
	const AT = new Date(CONFIRMED).toISOString();

	const cleanup = (create: Promise<unknown>, keys: () => readonly ListedKey[]) => {
		const events: string[] = [];
		const creating = createOutcome(create);
		void creating.then((outcome) => events.push(`create ${outcome}`));
		const run = retireKey(NAME, {
			creating,
			remove: async () => {
				events.push('delete');
			},
			list: async () => {
				events.push('list');
				return keys();
			},
			now: () => CONFIRMED,
			waitMs: 50
		});
		return { events, run };
	};

	it('waits for a pending create, then deletes, then confirms with a list', async () => {
		const created = Promise.withResolvers<unknown>();
		const { events, run } = cleanup(created.promise, () => []);
		setTimeout(() => created.resolve({ deployKey: 'value' }), 10);
		expect(await run).toEqual({
			name: 'Read key deleted, list_deploy_keys confirms',
			passed: true,
			ids: `key ${NAME}, confirmed ${AT}`
		});
		expect(events).toEqual(['create answered', 'delete', 'list']);
	});

	it('confirms after Convex answered the create with an error', async () => {
		const { events, run } = cleanup(Promise.reject(new Error('Convex answered 400.')), () => []);
		expect((await run).passed).toBe(true);
		expect(events).toEqual(['create answered', 'delete', 'list']);
	});

	it('stays unconfirmed after a create that got no answer, even with an empty list', async () => {
		const convex = Bun.serve({ port: 0, fetch: () => new Promise<Response>(() => {}) });
		try {
			const create = request(convex.url.href, { method: 'POST' }, 'Convex', 10);
			await create.catch(() => {});
			const { events, run } = cleanup(create, () => []);
			expect(await run).toEqual({
				name: 'Read key cleanup unconfirmed',
				passed: false,
				ids: `key ${NAME}, create outcome unknown, checked ${AT}`
			});
			expect(events).toEqual(['create no answer', 'delete', 'list']);
		} finally {
			await convex.stop(true);
		}
	});

	it('reports cleanup unconfirmed while the create outcome is unknown', async () => {
		const { events, run } = cleanup(new Promise(() => {}), () => []);
		expect(await run).toEqual({
			name: 'Read key cleanup unconfirmed',
			passed: false,
			ids: `key ${NAME}, create outcome unknown, checked ${AT}`
		});
		expect(events).toEqual([]);
	});

	it('fails when the key is still listed or the list does not answer', async () => {
		const still = cleanup(Promise.resolve(null), () =>
			listedKeys([listed(700, NAME, ['deployment:data:view'])])
		);
		expect(await still.run).toEqual({
			name: 'Read key deleted, list_deploy_keys confirms',
			passed: false,
			ids: `key 700 still listed, confirmed ${AT}`
		});
		const silent = cleanup(Promise.resolve(null), () => {
			throw new NoAnswer('Convex did not answer.');
		});
		expect(await silent.run).toEqual({
			name: 'Read key cleanup unconfirmed',
			passed: false,
			ids: `key ${NAME}, list_deploy_keys did not answer, checked ${AT}`
		});
	});

	it('waits for a promise only within its budget', async () => {
		expect(await within(Promise.resolve('answered'), 50)).toBe('answered');
		expect(await within(new Promise(() => {}), 20)).toBe('pending');
	});
});

const SIGNAL_PRELOAD = `
import { appendFileSync } from 'node:fs';
const trace = (line) => appendFileSync(process.env.RECOVERY_TRACE, line + '\\n');
const now = Date.now();
const state = {
	'SaasStarter/shadow/Backend': { status: 'created', attr: { deploymentName: 'fake-otter-123', url: 'https://fake-otter-123.convex.cloud' } },
	'SaasStarter/shadow/RunKey': { status: 'replaced', attr: { keyId: 502, expiresAt: now - 600000 }, old: { status: 'created', attr: { keyId: 501, expiresAt: now - 7200000 } } }
};
let keys = [];
globalThis.fetch = async (input, init) => {
	const pathname = new URL(String(input)).pathname;
	if (pathname.endsWith('/accounts')) return Response.json({ result: [{ id: 'account-1' }] });
	if (pathname.endsWith('/deployments')) return Response.json({ result: { deployments: [{ id: 'd-1', created_on: '2026-12-09T00:00:00Z', versions: [{ version_id: 'v-1', percentage: 100 }] }] } });
	if (pathname.endsWith('/versions')) return Response.json({ result: { items: [{ id: 'v-1' }] }, result_info: { total_count: 1 } });
	if (pathname.endsWith('/e2e-config.json')) return Response.json({ versionId: 'v-1' });
	if (pathname.endsWith('/version.json')) return Response.json({ version: process.env.RECOVERY_SHA });
	if (pathname.endsWith('/create_deploy_key')) {
		const body = JSON.parse(String(init.body));
		trace('create started');
		await Bun.sleep(300);
		keys = [{ id: 700, name: body.name, creationTime: now, expiresAt: body.expiresAt, allowedActions: body.allowedActions }];
		return Response.json({ deployKey: 'dev:fake-otter-123|value' });
	}
	if (pathname.endsWith('/delete_deploy_key')) {
		await Bun.sleep(100);
		keys = [];
		trace('delete');
		return Response.json({});
	}
	if (pathname.endsWith('/list_deploy_keys')) {
		trace('list ' + keys.length);
		return Response.json(keys);
	}
	throw new Error('unexpected request ' + pathname);
};
const child = (stdout) => ({ stdout: new Response(stdout).body, exited: Promise.resolve(0), kill() {} });
const row = (document) => JSON.stringify(document) + '\\n';
const tables = {
	aiChatThreads: row({ _id: 'k57fixture', threadId: 'e2e-fixture-0f3a7c52-9e1d-4b8a-a6c4-2d5e8f1b9a07-run5' }),
	aiChatHistoryMigration: row({ _id: 'k58migration', version: 1, status: 'complete', processed: 1 }),
	user: row({ _id: 'k1admin', email: 'admin@preview.dev' })
};
Bun.spawn = (args) => {
	if (args.includes('state')) return child(JSON.stringify(state));
	if (args.includes('--porcelain')) return child('');
	if (args.includes('data')) {
		trace('data read');
		return child(tables[args[args.indexOf('data') + 1]] ?? '');
	}
	trace('launched ' + args.find((arg) => String(arg).endsWith('.ts')));
	return child('');
};
`;

describe('a signal during the phase', () => {
	it('stops the phase before any read or deploy and deletes the read key', async () => {
		const dir = mkdtempSync(path.join(tmpdir(), 'recovery-signal-'));
		try {
			const preload = path.join(dir, 'preload.js');
			const trace = path.join(dir, 'trace');
			writeFileSync(preload, SIGNAL_PRELOAD);
			writeFileSync(trace, '');
			const child = Bun.spawn(
				[
					process.execPath,
					'--preload',
					preload,
					path.join(import.meta.dirname, 'recovery.ts'),
					'clean',
					'--stage',
					'shadow',
					'--dir',
					dir,
					'--sha',
					SHA
				],
				{
					env: {
						PATH: process.env.PATH,
						RECOVERY_TRACE: trace,
						RECOVERY_SHA: SHA,
						CLOUDFLARE_ACCOUNT_ID: 'account-1',
						CLOUDFLARE_API_TOKEN: 'cloudflare-token',
						CONVEX_ACCESS_TOKEN: 'convex-token',
						CONVEX_PROJECT_ID: '42',
						WORKERS_SUBDOMAIN: 'zone'
					},
					stdin: 'ignore',
					stdout: 'pipe',
					stderr: 'pipe'
				}
			);
			const deadline = Date.now() + 5_000;
			while (!readFileSync(trace, 'utf8').includes('create started') && Date.now() < deadline)
				await Bun.sleep(5);
			child.kill('SIGTERM');
			const [stdout, exit] = await Promise.all([new Response(child.stdout).text(), child.exited]);
			const events = readFileSync(trace, 'utf8').trim().split('\n');
			expect(exit).toBe(1);
			expect(events).toEqual(['create started', 'list 1', 'delete', 'list 0']);
			expect(
				stdout.split('\n').filter((line) => line.startsWith('PASS  Read key deleted'))
			).toHaveLength(1);
			expect(stdout).toContain('FAIL  Phase interrupted by SIGTERM');
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('the wait before the clean run', () => {
	it('passes only from 5 minutes after the failed key expired', () => {
		const at = (now: number) => checks.expiry(failedState, now).passed;
		expect(at(FAILED_EXPIRY + EXPIRY_MARGIN_MS - 1)).toBe(false);
		expect(at(FAILED_EXPIRY + EXPIRY_MARGIN_MS)).toBe(true);
		expect(checks.expiry(failedState, FAILED_EXPIRY + EXPIRY_MARGIN_MS).ids).toBe(
			`key ${FAILED_KEY}, expiresAt ${new Date(FAILED_EXPIRY).toISOString()}, now ${new Date(FAILED_EXPIRY + EXPIRY_MARGIN_MS).toISOString()}`
		);
	});

	it('fails when the stage holds no replaced key', () => {
		expect(checks.expiry(baselineState, FAILED_EXPIRY * 2).passed).toBe(false);
	});
});

describe('the clean run', () => {
	const run = (overrides: Partial<Parameters<typeof checks.clean>[0]> = {}) =>
		checks.clean({
			sha: SHA,
			exit: 0,
			probeExit: 0,
			log: SEEDED_LOG,
			before: { ...snapshot(failedState), data: data() },
			after: {
				...snapshot(cleanState, { served: { versionId: 'v-2', sha: SHA } }),
				data: data()
			},
			keys: listedKeys([
				listed(CLEAN_KEY, 'release-9002-1', RUN_KEY_ACTIONS),
				listed(700, 'recovery-read-9002-1-clean', ['deployment:data:view'])
			]),
			...overrides
		});

	it('passes when the stage converged and nothing ran twice', () => {
		expect(failing(run())).toEqual([]);
	});

	it('stops when a replaced key is still listed', () => {
		const lines = run({
			keys: listedKeys([
				listed(CLEAN_KEY, 'release-9002-1', RUN_KEY_ACTIONS),
				listed(BASELINE_KEY, 'release-9000-1', RUN_KEY_ACTIONS)
			])
		});
		expect(failing(lines)).toEqual(['list_deploy_keys holds the clean key and no replaced key']);
		expect(lines.find((line) => !line.passed)?.ids).toContain(`left ${BASELINE_KEY}`);
	});

	it('stops when migration pages ran again', () => {
		expect(
			failing(
				run({
					after: {
						...snapshot(cleanState, { served: { versionId: 'v-2', sha: SHA } }),
						data: data({ migration: [migration('complete', 6)] })
					}
				})
			)
		).toEqual(['Migration progress document byte-identical before and after, status complete']);
	});

	it('stops when a restart replaced the migration document with equal progress', () => {
		const lines = run({
			after: {
				...snapshot(cleanState, { served: { versionId: 'v-2', sha: SHA } }),
				data: data({ migration: [migration('complete', 3, 'k58restarted')] })
			}
		});
		expect(failing(lines)).toEqual([
			'Migration progress document byte-identical before and after, status complete'
		]);
		expect(lines.find((line) => !line.passed)?.ids).toBe(
			'_id k58restarted, version 1, status complete, processed 3'
		);
	});

	it('stops when the seed wrote, updatedAt included', () => {
		const touched = data({
			seed: {
				users: [STRANGER, USER],
				accounts: [ACCOUNT],
				preferences: [preference(1_765_300_000_000)]
			}
		});
		expect(
			failing(
				run({
					after: {
						...snapshot(cleanState, { served: { versionId: 'v-2', sha: SHA } }),
						data: touched
					}
				})
			)
		).toEqual(['Seed documents byte-identical, updatedAt included']);
		expect(failing(run({ log: SEED_FAILED_LOG }))).toEqual([
			'AfterPush log: preview admin seeded, no seeding failure'
		]);
	});

	it('fails when the served version did not move', () => {
		expect(failing(run({ after: { ...snapshot(cleanState), data: data() } }))).toEqual([
			'Served SHA is the run SHA and the versionId is new'
		]);
	});
});

describe('the destroy run', () => {
	const run = (overrides: Partial<Parameters<typeof checks.destroy>[0]> = {}) =>
		checks.destroy({
			exit: 0,
			workerStatus: 404,
			workerName: 'saas-starter-shadow',
			deployments: [
				{
					kind: 'cloud',
					id: 1,
					name: 'calm-cow-456',
					reference: 'production',
					deploymentType: 'prod'
				},
				{
					kind: 'cloud',
					id: 2,
					name: 'brave-fox-789',
					reference: 'pr-12',
					deploymentType: 'preview'
				}
			],
			deploymentName: 'happy-otter-123',
			stateFiles: ['SaasStarter/prod/'],
			...overrides
		});

	it('passes when the Worker, the deployment and the state are gone', () => {
		expect(failing(run())).toEqual([]);
	});

	it('names each resource destroy left behind', () => {
		const lines = run({
			workerStatus: 200,
			deployments: [{ kind: 'cloud', id: 3, name: 'happy-otter-123', reference: 'shadow' }],
			stateFiles: ['SaasStarter/prod/', 'SaasStarter/shadow/']
		});
		expect(failing(lines)).toEqual([
			'Worker saas-starter-shadow absent',
			'Convex deployment shadow absent',
			'No SaasStarter/shadow state left'
		]);
		expect(lines.map((line) => line.ids)).toContain('SaasStarter/shadow/');
	});

	it('waits for a clean run before destroying', () => {
		expect(checks.destroyPreconditions(failedState).passed).toBe(false);
		expect(checks.destroyPreconditions(cleanState).passed).toBe(true);
	});
});
