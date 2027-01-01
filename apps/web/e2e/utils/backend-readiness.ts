import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ConvexHttpClient } from 'convex/browser';
import { setTimeout as sleep } from 'node:timers/promises';
import { api } from '@repo/backend/convex/_generated/api.js';
import { TEST_STARTUP_STATUS } from '@repo/backend/scripts/local-convex-env.ts';

const DEFAULT_TIMEOUT_MS = 90_000;
const DEFAULT_POLL_INTERVAL_MS = 1000;

export interface BackendReadinessOptions {
	/** Total budget for all attempts. The default covers a deployed backend. */
	timeoutMs?: number;
	/** Pause between two health checks. Only tests override the default. */
	pollIntervalMs?: number;
	/**
	 * Keep asking after a rejected secret. A restarted local backend answers with the secret of
	 * its last run until convex-vite has set the current one.
	 */
	secretArrivesLate?: boolean;
}

/**
 * Waits until the local test server deployed this checkout. A backend with data from an earlier
 * run answers before that, with the functions of that run. A failed deploy ends the server, which
 * the caller watches.
 */
export async function waitForLocalDeploy({
	timeoutMs,
	pollIntervalMs = 200,
	cwd = process.cwd()
}: {
	timeoutMs: number;
	pollIntervalMs?: number;
	cwd?: string;
}): Promise<void> {
	const status = path.join(cwd, '.convex', TEST_STARTUP_STATUS);
	const deployed = () =>
		existsSync(status) && JSON.parse(readFileSync(status, 'utf8')).outcome === 'success';
	const deadline = Date.now() + timeoutMs;
	while (!deployed()) {
		if (Date.now() >= deadline)
			throw new Error(`The local test backend was not deployed within ${timeoutMs}ms`);
		await sleep(pollIntervalMs);
	}
}

/**
 * Wait until the Convex backend reports ready via api.tests.health.
 *
 * convex-vite starts the backend and its deploy after vite begins serving,
 * so Playwright's
 * webServer port-check on the test vite port (derived per project, see
 * scripts/dev-ports.ts) succeeds well before Convex is reachable. Without
 * this gate, the first signup HTTP call can hit a 500 from a not-yet-ready
 * backend and globalSetup's existing retry only covers transient network errors.
 *
 * The probe also doubles as a propagation check: if AUTH_E2E_TEST_SECRET didn't
 * reach the backend (vite.config.ts envVars wiring), the call returns
 * Unauthorized and we fail with a clear error, at once for a deployed backend.
 *
 * The time budget is binding: ConvexHttpClient.query has no deadline of its
 * own, so everything here relies on an AbortController triggered by a single
 * overall timer. A backend that accepts the connection and then stays silent
 * would otherwise let the call wait past the deadline because it was only
 * checked after the query.
 */
export async function waitForBackendReady(
	convexUrl: string,
	secret: string,
	options: BackendReadinessOptions = {}
): Promise<void> {
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;

	const controller = new AbortController();
	const deadlineTimer = setTimeout(() => controller.abort(), timeoutMs);

	// Dedicated client for the readiness loop: its transport uses the signal,
	// while the caller's regular setup client remains unaffected and survives
	// the abort.
	const client = new ConvexHttpClient(convexUrl, {
		fetch: Object.assign(
			(input: Parameters<typeof fetch>[0], init?: RequestInit) =>
				fetch(input, { ...init, signal: controller.signal }),
			{ preconnect: fetch.preconnect }
		)
	});

	const start = Date.now();
	// The timer alone is not enough: if the budget expires between two ticks,
	// neither another query may start nor may a late response count as success.
	const pastDeadline = () => controller.signal.aborted || Date.now() - start >= timeoutMs;

	let lastError: unknown;
	console.log('[Setup] Waiting for Convex backend readiness (api.tests.health)...');

	try {
		while (!pastDeadline()) {
			try {
				const r = await client.query(api.tests.health, { secret });
				if (pastDeadline()) break;
				if (r?.ok) {
					console.log(`[Setup] Backend ready after ${Date.now() - start}ms`);
					return;
				}
			} catch (err) {
				// An abort means the deadline expired, not that the backend failed.
				if (pastDeadline()) break;

				// Distinguish auth failure (config bug, fail fast) from cold-boot/network errors (retry).
				// A deployed backend that returns "Unauthorized" keeps doing so.
				const message = err instanceof Error ? err.message : String(err);
				if (message.includes('Unauthorized: Invalid test secret')) {
					lastError = new Error(
						'Test backend rejected AUTH_E2E_TEST_SECRET. The value in the environment or in ' +
							'apps/web/.env.test differs from the one set on the backend.',
						{ cause: err }
					);
					if (!options.secretArrivesLate) throw lastError;
				} else {
					lastError = err;
				}
			}

			try {
				// The pause uses the same signal so the timer ends it instead of leaving
				// behind an unobserved loser in a promise race.
				await sleep(pollIntervalMs, undefined, { signal: controller.signal });
			} catch {
				break;
			}
		}

		console.error('[Setup] Last error from health probe:', lastError);
		throw new Error(`Test backend never reported ready (api.tests.health) within ${timeoutMs}ms`);
	} finally {
		clearTimeout(deadlineTimer);
		// End any request still in flight along with its open response body, even
		// when the loop exits through the authentication error path.
		controller.abort();
	}
}
