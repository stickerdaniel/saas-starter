import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'bun:test';
import {
	checks,
	functionsFailed,
	readRunLogs,
	SCHEMA_FAILURE,
	summary,
	type Treatment
} from './diagnostics.ts';
import { removeTempDirs, tempDir } from './tests/temp-dirs.ts';

afterAll(removeTempDirs);

const DASH = String.fromCodePoint(0x2014);
const MARKER = `run3-marker-123-1-${'a1'.repeat(8)}`;

const PRETTY_LINES = `
import { prettyLine } from './node_modules/alchemy/src/Util/ConsoleSink.ts';
for (const [resource, text, colors] of JSON.parse(await Bun.stdin.text()))
	console.log(prettyLine({ date: new Date(0), level: 'Error', text, resource, colors }));
`;

const alchemyLines = (lines: ReadonlyArray<readonly [string, string, boolean]>) =>
	Bun.spawnSync([process.execPath, '-e', PRETTY_LINES], {
		cwd: import.meta.dirname,
		stdin: Buffer.from(JSON.stringify(lines))
	}).stdout.toString();

const failedWith = (text: string, colors = false) =>
	alchemyLines([
		['Prepare', 'updated (40s)', colors],
		['Functions', text, colors]
	]);

const TREATMENT_LOG = failedWith(
	`fail ${DASH} CodePushFailed: convex deploy failed with exit code 1. (12s)`
);

const CLI_OUTPUT = [
	'Schema validation failed.',
	'Document with ID "k57a" in table "aiUsage" does not match the schema: Object contains extra field `provider` that is not in the validator.',
	'Path: .models[0]',
	`Object: {inputTokens: 0.0, model: "rehearsal/no-provider", outputTokens: 0.0, provider: "${MARKER}", totalTokens: 0.0}`
].join('\n');

const runLog = (argv: readonly string[], scope: string, messages: readonly string[] = []) =>
	[
		{
			time: 0,
			level: 'info',
			kind: 'run',
			process: 'cli',
			scope,
			trace: { traceId: '0'.repeat(32), spanId: '0'.repeat(16) },
			attributes: {},
			data: { version: '2.0.0-beta.88', pid: 4242, cwd: '/runner/infra', argv }
		},
		...messages.map((message) => ({
			time: 1,
			level: 'error',
			kind: 'log',
			process: 'cli',
			scope,
			attributes: {},
			data: { message, cause: null }
		}))
	]
		.map((record) => `${JSON.stringify(record)}\n`)
		.join('');

const DEPLOY_LOG = runLog(['deploy', '--stage', 'prod', '--yes'], 'project', [
	'convex deploy failed with exit code 1.'
]);
const STATE_READ_LOG = runLog(['state', 'read', '--recursive', 'SaasStarter/prod'], 'global');

const treatment = (overrides: Partial<Treatment> = {}): Treatment => ({
	exit: 1,
	log: TREATMENT_LOG,
	runLogs: [
		{ project: true, text: DEPLOY_LOG },
		{ project: false, text: STATE_READ_LOG }
	],
	output: 'attempted=true\n',
	summary: 'Stack deploy with the planted schema\n',
	...overrides
});

const failing = (verdicts: ReadonlyArray<{ name: string; passed: boolean }>) =>
	verdicts.filter((verdict) => !verdict.passed).map((verdict) => verdict.name);

describe('push controls', () => {
	it('pass when the failed push printed the schema failure and the marker', () => {
		expect(failing(checks.control(MARKER, { exit: 1, log: CLI_OUTPUT }))).toEqual([]);
		expect(
			failing(checks.provider(MARKER, { exit: 1, log: `CodePushFailed: ${CLI_OUTPUT}` }))
		).toEqual([]);
	});

	it('fail when the output lacks the marker, the log is empty or the push succeeded', () => {
		expect(failing(checks.control(MARKER, { exit: 1, log: SCHEMA_FAILURE }))).toEqual([
			'Direct push printed the marker'
		]);
		expect(failing(checks.provider(MARKER, { exit: 1, log: '' }))).toEqual([
			'Provider push printed the schema failure',
			'Provider push printed the marker'
		]);
		expect(failing(checks.control(MARKER, { exit: 0, log: CLI_OUTPUT }))).toEqual([
			'Direct push exited nonzero'
		]);
		expect(failing(checks.control(MARKER, { exit: null, log: null }))).toHaveLength(3);
	});
});

describe('treatment', () => {
	it('passes when every channel is free of the marker', () => {
		expect(failing(checks.treatment(MARKER, treatment()))).toEqual([]);
	});

	it('finds the marker in any channel', () => {
		expect(
			failing(
				checks.treatment(MARKER, {
					exit: 1,
					log: `${TREATMENT_LOG}${MARKER}\n`,
					runLogs: [
						{ project: true, text: DEPLOY_LOG },
						{ project: false, text: runLog(['state', 'read'], 'global', [MARKER]) }
					],
					output: `attempted=true\nleak=${MARKER}\n`,
					summary: `| ${MARKER} |`
				})
			)
		).toEqual([
			'Marker absent: stack output',
			'Marker absent: Alchemy run logs',
			'Marker absent: step outputs',
			'Marker absent: step summary'
		]);
	});

	it('fails on an empty or unreadable channel', () => {
		expect(failing(checks.treatment(MARKER, treatment({ log: '' })))).toEqual([
			'Stack log: Functions failed with convex deploy failed with exit code 1.',
			'Marker absent: stack output'
		]);
		expect(
			failing(checks.treatment(MARKER, treatment({ runLogs: null, output: '', summary: null })))
		).toEqual([
			'Stack deploy wrote its Alchemy run log',
			'Marker absent: Alchemy run logs',
			'Marker absent: step outputs',
			'Marker absent: step summary'
		]);
		expect(failing(checks.treatment(MARKER, treatment({ summary: '' })))).toEqual([
			'Marker absent: step summary'
		]);
	});

	it('fails when only another Alchemy command wrote a run log', () => {
		for (const runLogs of [
			[{ project: false, text: STATE_READ_LOG }],
			[
				{
					project: true,
					text: runLog(['state', 'read', '--recursive', 'SaasStarter/prod'], 'project')
				}
			],
			[{ project: false, text: DEPLOY_LOG }]
		])
			expect(failing(checks.treatment(MARKER, treatment({ runLogs })))).toEqual([
				'Stack deploy wrote its Alchemy run log'
			]);
	});

	it('accepts the failure line with colours', () => {
		expect(
			functionsFailed(
				failedWith(`fail ${DASH} CodePushFailed: convex deploy failed with exit code 1. (3s)`, true)
			)
		).toBe(true);
	});

	it('fails when Functions failed for another reason or kept the CLI output', () => {
		for (const text of [
			`fail ${DASH} CodePushFailed: convex deploy failed with exit code 1. Last output: (12s)`,
			`fail ${DASH} VariablesOwnedBySomeoneElse: Environment variables SITE_URL already hold other values. (2s)`,
			`fail ${DASH} CodePushFailed: convex deploy failed with exit code 2. (12s)`,
			`updated (12s)`
		])
			expect(failing(checks.treatment(MARKER, treatment({ log: failedWith(text) })))).toEqual([
				'Stack log: Functions failed with convex deploy failed with exit code 1.'
			]);
		const prepareFailed = alchemyLines([
			['Prepare', `fail ${DASH} CodePushFailed: convex deploy failed with exit code 1. (1s)`, false]
		]);
		expect(functionsFailed(prepareFailed)).toBe(false);
	});
});

const state = (status: string, extra: Record<string, unknown> = {}) =>
	JSON.stringify({
		'SaasStarter/prod/Backend': { status: 'updated' },
		'SaasStarter/prod/Functions': {
			status,
			props: { env: { SITE_URL: 'https://saas-starter.zone.workers.dev' } },
			...extra
		}
	});

describe('state', () => {
	it('expects Functions updating after the failed deploy, without the marker', () => {
		expect(failing(checks.failedState(MARKER, state('updating')))).toEqual([]);
		expect(failing(checks.failedState(MARKER, state('updated')))).toEqual([
			'Functions is updating after the failed deploy'
		]);
		expect(failing(checks.failedState(MARKER, state('updating', { error: MARKER })))).toEqual([
			'Marker absent: Alchemy state'
		]);
		expect(failing(checks.failedState(MARKER, null))).toHaveLength(2);
	});

	it('expects a settled Functions after the recovery', () => {
		expect(
			failing(checks.recovery({ deployExit: 0, probeExit: 0, state: state('updated') }))
		).toEqual([]);
		expect(
			failing(checks.recovery({ deployExit: 1, probeExit: null, state: state('updating') }))
		).toEqual(['Recovery deploy exited 0', 'Probe passed', 'Functions is no longer updating']);
	});
});

describe('run logs', () => {
	it('reads every ndjson file and needs the project log directory', async () => {
		const project = await tempDir('diagnostics-log-');
		const home = await tempDir('diagnostics-home-');
		const missing = path.join(project, 'missing');
		expect(readRunLogs({ project, others: [home, missing] })).toBeNull();
		await fs.mkdir(path.join(home, 'nested'));
		await fs.writeFile(path.join(home, 'nested', 'b-pid1.ndjson'), STATE_READ_LOG);
		await fs.writeFile(path.join(home, 'notes.txt'), 'not a run log');
		const stateOnly = readRunLogs({ project, others: [home, missing] });
		expect(stateOnly).toEqual([{ project: false, text: STATE_READ_LOG }]);
		expect(readRunLogs({ project: missing, others: [home] })).toBeNull();
		expect(failing(checks.treatment(MARKER, treatment({ runLogs: stateOnly })))).toEqual([
			'Stack deploy wrote its Alchemy run log'
		]);
		await fs.writeFile(path.join(project, 'a-pid2.ndjson'), DEPLOY_LOG);
		const both = readRunLogs({ project, others: [home, missing] });
		expect(both).toHaveLength(2);
		expect(failing(checks.treatment(MARKER, treatment({ runLogs: both })))).toEqual([]);
		await fs.writeFile(path.join(home, 'c-pid3.ndjson'), '');
		expect(readRunLogs({ project, others: [home] })).toBeNull();
	});
});

describe('summary', () => {
	it('fails on a condition that never ran', () => {
		const ran = [
			...checks.control(MARKER, { exit: 1, log: CLI_OUTPUT }),
			...checks.treatment(MARKER, treatment())
		];
		const { text, passed } = summary(ran);
		expect(passed).toBe(false);
		expect(text).toContain('| Direct push printed the marker | PASS |');
		expect(text).toContain('| Probe passed | FAIL (not run) |');
		expect(text).not.toContain(MARKER);
	});
});
