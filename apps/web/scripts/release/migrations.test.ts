import { afterEach, describe, expect, it, vi } from 'vitest';
import { commandHarness as harness } from './__fixtures__/execution';
import { prepareAiChatHistory, prepareOrganizations } from './migrations';
import { deployedTarget } from './target';

const target = deployedTarget({}, 'curious-lark-703');

describe('AI history migration preflight', () => {
	afterEach(() => vi.useRealTimers());
	it('uses the returned deployment target instead of the shell target', async () => {
		const h = harness({ CONVEX_DEPLOYMENT: 'dev:wrong-target' });
		await prepareAiChatHistory(deployedTarget(h.execution.env, 'curious-lark-703'), h.execution);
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
	it('rejects a missing target before executing any command', async () => {
		const h = harness();
		expect(() => deployedTarget(h.execution.env, null)).toThrow('requires the deployed');
		expect(h.events).toEqual([]);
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
