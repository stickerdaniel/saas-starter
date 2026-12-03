import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { operationTimeout, runFixtureCheck } from './fixture-browser.ts';

const browser = vi.hoisted(() => ({
	closing: Promise.withResolvers<void>()
}));

vi.mock('@playwright/test', () => ({
	chromium: {
		launch: async () => ({
			newPage: async () => ({
				setDefaultTimeout() {},
				setDefaultNavigationTimeout() {},
				on() {}
			}),
			close: () => {
				browser.closing.resolve();
				return new Promise<never>(() => {});
			}
		})
	}
}));

vi.mock('vite', () => ({
	createServer: async () => ({
		listen: async () => {},
		close: async () => {},
		httpServer: { address: () => ({ address: '127.0.0.1', family: 'IPv4', port: 4173 }) }
	})
}));

class ProcessExit {
	constructor(readonly status: number) {}
}

const exitCode = process.exitCode;
let warnings: string[];

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	browser.closing = Promise.withResolvers<void>();
	warnings = [];
	vi.spyOn(console, 'log').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation((message: string) => warnings.push(message));
	vi.spyOn(process, 'exit').mockImplementation((code) => {
		throw new ProcessExit(Number(code ?? process.exitCode ?? 0));
	});
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	process.exitCode = exitCode;
});

async function checkWithStuckBrowserClose(run: () => Promise<void>) {
	const outcome = runFixtureCheck({
		label: 'Stuck close check',
		fixture: 'Fixture.svelte',
		run
	}).then(
		() => ({ settled: 'returned', exitCode: process.exitCode }),
		(error: unknown) => ({ settled: 'threw', error })
	);
	await browser.closing.promise;
	await vi.advanceTimersByTimeAsync(operationTimeout);
	return outcome;
}

test('a passing check exits 0 with a warning when the browser close stays stuck', async () => {
	expect(await checkWithStuckBrowserClose(async () => {})).toEqual({
		settled: 'threw',
		error: new ProcessExit(0)
	});
	expect(warnings).toEqual([expect.stringContaining('Browser shutdown exceeded')]);
});

test('a failing check keeps its error when the browser close stays stuck', async () => {
	const failure = new Error('The header must stay visible');
	expect(
		await checkWithStuckBrowserClose(async () => {
			throw failure;
		})
	).toEqual({ settled: 'threw', error: failure });
	expect(warnings).toEqual([expect.stringContaining('Browser shutdown exceeded')]);
});
