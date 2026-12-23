import { EventEmitter } from 'node:events';
import type { Page } from '@playwright/test';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { operationTimeout, runFixtureCheck, shutdownTimeout } from './fixture-browser.ts';

const browser = vi.hoisted(() => ({
	closing: Promise.withResolvers<void>(),
	closes: false
}));

vi.mock('@playwright/test', () => ({
	chromium: {
		launch: async () => ({
			newPage: async () =>
				Object.assign(new EventEmitter(), {
					setDefaultTimeout() {},
					setDefaultNavigationTimeout() {},
					mainFrame: () => 'main frame',
					route: async () => {}
				}),
			close: () => {
				browser.closing.resolve();
				return browser.closes ? Promise.resolve() : new Promise<never>(() => {});
			}
		})
	},
	expect: { configure: () => undefined }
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
	browser.closes = false;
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
	await vi.advanceTimersByTimeAsync(shutdownTimeout);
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

function request(path: string) {
	return {
		url: () => `http://fixture${path}`,
		isNavigationRequest: () => path === '/',
		frame: () => 'main frame'
	};
}

async function checkWithPage(elapsed: number, run: (events: EventEmitter) => Promise<void>) {
	browser.closes = true;
	const running = Promise.withResolvers<void>();
	const outcome = runFixtureCheck({
		label: 'Page load check',
		fixture: 'Fixture.svelte',
		run: (page: Page) => {
			running.resolve();
			return run(page as unknown as EventEmitter);
		}
	}).then(
		() => 'passed',
		(error: Error) => error.message
	);
	await running.promise;
	await vi.advanceTimersByTimeAsync(elapsed);
	return outcome;
}

test('a page load that keeps finishing requests may outlast the operation timeout', async () => {
	const outcome = await checkWithPage(operationTimeout * 4.8, async (events) => {
		const modules = ['/', '/a.js', '/b.js', '/c.js'].map(request);
		for (const module of modules) events.emit('request', module);
		for (const module of modules) {
			await new Promise((resolve) => setTimeout(resolve, operationTimeout * 0.9));
			events.emit('requestfinished', module);
		}
		events.emit('load');
		await new Promise((resolve) => setTimeout(resolve, operationTimeout * 1.1));
	});
	expect(outcome).toBe('passed');
});

test('a page load without a finished request fails and names what it waits for', async () => {
	const outcome = await checkWithPage(operationTimeout, async (events) => {
		const [document, stuck] = [request('/'), request('/stuck.js')];
		events.emit('request', document);
		events.emit('requestfinished', document);
		events.emit('request', stuck);
		await new Promise<never>(() => {});
	});
	expect(outcome).toMatch(/Page load stalled.*http:\/\/fixture\/stuck\.js/);
});

test('a page error ends the check while it still waits for an element', async () => {
	const outcome = await checkWithPage(0, async (events) => {
		events.emit('response', { url: () => '/missing.js', status: () => 404 });
		events.emit('pageerror', new Error('The fixture script failed to load'));
		await new Promise<never>(() => {});
	});
	expect(outcome).toMatch(/failed to load\n\/missing\.js \(404\)/);
});
