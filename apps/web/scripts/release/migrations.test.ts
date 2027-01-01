import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commandHarness as harness, type Reply } from './__fixtures__/execution';
import {
	prepareAiChatHistory,
	prepareOrganizations,
	prepareSupportSearchText,
	prepareVisitorSessions
} from './migrations';
import { hostedTarget } from './target';

const target = hostedTarget({}, { kind: 'named', name: 'curious-lark-703' });

const START = 'bunx convex run --deployment-name curious-lark-703 aiChat/activityMigration:start';
const COMPLETE = { stdout: '{\n  "processed": 0,\n  "status": "complete",\n  "version": 1\n}\n' };
const cliFailure = (error: string) => ({
	exitCode: 1,
	stderr: `✖ Failed to run function "aiChat/activityMigration:start":\n${error}\n`
});
const refused = (code: string) =>
	cliFailure(`Error: {"code":"${code}","message":"runtime-secret"}`);

function replies(...answers: Reply[]) {
	let calls = 0;
	return harness({}, () => answers[Math.min(calls++, answers.length - 1)]!);
}

describe('AI history migration preflight', () => {
	beforeEach(() => {
		vi.spyOn(console, 'warn').mockImplementation(() => undefined);
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});
	it('starts again after transient failures and names each one in the log', async () => {
		const h = replies(
			refused('TooManyConcurrentRequests'),
			cliFailure('TypeError: fetch failed'),
			cliFailure('TypeError: terminated'),
			COMPLETE
		);
		await expect(prepareAiChatHistory(target, h.execution)).resolves.toBeUndefined();
		expect(h.events).toEqual([START, 'wait:2000', START, 'wait:4000', START, 'wait:8000', START]);
		expect(vi.mocked(console.warn).mock.calls.flat()).toEqual([
			'AI history migration: Convex answered TooManyConcurrentRequests. Attempt 1 of 5, next in 2 s.',
			'AI history migration: The request to Convex got no complete answer. Attempt 2 of 5, next in 4 s.',
			'AI history migration: The request to Convex got no complete answer. Attempt 3 of 5, next in 8 s.'
		]);
	});
	it('blocks a build when a transient failure lasts through every attempt', async () => {
		const h = replies(refused('InternalServerError'));
		await expect(prepareAiChatHistory(target, h.execution)).rejects.toMatchObject({
			code: 'command_failed',
			message: expect.stringContaining('Convex answered InternalServerError.')
		});
		expect(h.events.filter((event) => event === START)).toHaveLength(5);
	});
	it.each([
		[
			'a function that threw',
			'Error: [Request ID: f8fd3db05ab01dd0] Server Error\nUncaught TypeError: runtime-secret\n    at handler (../convex/aiChat/activityMigration.ts:12:3)',
			'The function threw TypeError in request f8fd3db05ab01dd0.'
		],
		[
			'a function that threw the text of a transient failure',
			`Error: [Request ID: f8fd3db05ab01dd0] Server Error\nUncaught Error: runtime-secret\n${refused('InternalServerError').stderr}`,
			'The Convex CLI printed an unrecognized error.'
		],
		[
			'a permanent refusal',
			'Error: {"code":"DeploymentNotFound","message":"runtime-secret"}',
			'Convex answered DeploymentNotFound.'
		],
		[
			'an unknown error',
			'Error: <html>runtime-secret</html>',
			'The Convex CLI printed an unrecognized error.'
		]
	])('blocks a build at once on %s and hides its text', async (_case, error, reason) => {
		const h = replies(cliFailure(error), COMPLETE);
		const failure = await prepareAiChatHistory(target, h.execution).catch(String);
		expect(failure).toContain(reason);
		expect(failure).not.toContain('runtime-secret');
		expect(h.events).toEqual([START]);
	});
	it('uses the returned deployment target instead of the shell target', async () => {
		const h = harness({ CONVEX_DEPLOYMENT: 'dev:wrong-target' });
		await prepareAiChatHistory(
			hostedTarget(h.execution.env, { kind: 'named', name: 'curious-lark-703' }),
			h.execution
		);
		expect(h.events).toEqual([
			'bunx convex run --deployment-name curious-lark-703 aiChat/activityMigration:start'
		]);
	});
	it('gives the organization gate its own migration module', async () => {
		const h = harness();
		await prepareOrganizations(target, h.execution);
		expect(h.events).toEqual([
			'bunx convex run --deployment-name curious-lark-703 organizations/provisioningMigration:start'
		]);
	});
	it('gives the visitor session gate its own migration module', async () => {
		const h = harness();
		await prepareVisitorSessions(target, h.execution);
		expect(h.events).toEqual([
			'bunx convex run --deployment-name curious-lark-703 visitors/sessionDataMigration:start'
		]);
	});
	it('gives the support search text gate its own migration module', async () => {
		const h = harness();
		await prepareSupportSearchText(target, h.execution);
		expect(h.events).toEqual([
			'bunx convex run --deployment-name curious-lark-703 support/searchTextMigration:start'
		]);
	});
	it.each([
		'not json',
		'null',
		'{"version":2,"status":"complete"}',
		'{"version":1,"status":"complete"}',
		'{"version":1,"status":"unknown"}'
	])('blocks a build on invalid progress %s', async (stdout) => {
		const h = harness({}, () => ({ stdout }));
		await expect(prepareAiChatHistory(target, h.execution)).rejects.toThrow(/progress/);
	});
	it('blocks a build on a command failure', async () => {
		const h = harness({}, () => ({ exitCode: 1 }));
		await expect(prepareAiChatHistory(target, h.execution)).rejects.toThrow('preflight failed');
	});
	it('waits for running progress, then accepts completion', async () => {
		vi.useFakeTimers();
		let calls = 0;
		const h = harness({}, () => ({
			stdout: JSON.stringify({
				version: 1,
				status: ++calls === 1 ? 'running' : 'complete',
				processed: 205
			})
		}));
		const pending = prepareAiChatHistory(target, h.execution);
		await vi.runAllTimersAsync();
		await pending;
		expect(h.events[1]).toBe(
			'bunx convex run --deployment-name curious-lark-703 aiChat/activityMigration:status'
		);
	});
	it('blocks a build when bounded polling cannot confirm completion', async () => {
		vi.useFakeTimers();
		const h = harness({}, () => ({
			stdout: JSON.stringify({ version: 1, status: 'running', processed: 100 })
		}));
		const result = expect(prepareAiChatHistory(target, h.execution)).rejects.toThrow(
			'has not completed'
		);
		await vi.runAllTimersAsync();
		await result;
		expect(h.events).toHaveLength(40);
	});
});
