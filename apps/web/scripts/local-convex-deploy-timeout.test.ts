import { ConvexBackend } from 'convex-vite-plugin/lib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOCAL_CONVEX_READY_TIMEOUT_MS } from '@repo/backend/scripts/local-convex-binary.ts';
import { parseDeployTimeout } from '@repo/backend/scripts/local-convex-env.ts';

const SLOW_FIRST_START_MS = 20_000;

const parse = (value: string | undefined) =>
	parseDeployTimeout({ LOCAL_CONVEX_DEPLOY_TIMEOUT_MS: value });

describe('parseDeployTimeout', () => {
	it('keeps the plugin default when the variable is unset or empty', () => {
		expect(parse(undefined)).toBeUndefined();
		expect(parse(' ')).toBeUndefined();
	});

	it('returns a positive integer of milliseconds', () => {
		expect(parse('300000')).toBe(300_000);
	});

	it.each(['0', '-1', '1.5', 'Infinity', 'five minutes'])('refuses %s', (value) => {
		expect(() => parse(value)).toThrow(`LOCAL_CONVEX_DEPLOY_TIMEOUT_MS="${value}"`);
	});
});

function backendAnsweringAfter(answerAfterMs: number) {
	vi.useFakeTimers();
	const start = Date.now();
	vi.stubGlobal('fetch', async (input: string) => {
		if (!input.endsWith('/version')) throw new Error(`Unexpected request to ${input}`);
		if (Date.now() - start < answerAfterMs) throw new TypeError('fetch failed');
		return new Response('unknown', { status: 200 });
	});
	const backend = new ConvexBackend(
		{
			instanceSecret: 'test-secret',
			adminKey: 'test-admin-key',
			healthCheckTimeout: LOCAL_CONVEX_READY_TIMEOUT_MS
		},
		'silent'
	);
	return backend.waitForReady().then(
		() => ({ readyAfterMs: Date.now() - start }),
		(error: Error) => ({ failedAfterMs: Date.now() - start, message: error.message })
	);
}

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('local Convex backend readiness', () => {
	it('accepts a slow first start that answers /version after 20 s', async () => {
		const outcome = backendAnsweringAfter(SLOW_FIRST_START_MS);

		await vi.advanceTimersByTimeAsync(LOCAL_CONVEX_READY_TIMEOUT_MS);

		expect(await outcome).toEqual({ readyAfterMs: expect.any(Number) });
	});
});
