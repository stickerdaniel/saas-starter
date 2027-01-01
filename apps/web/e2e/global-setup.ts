/**
 * Playwright Global Setup
 *
 * Waits for the backend, provisions the session signing key and opens the run's
 * ownership ledger (e2e/utils/owned-test-data.ts). It creates no accounts: each
 * authenticated worker creates its own (e2e/utils/test.ts), and global-teardown.ts
 * deletes everything the ledger lists.
 */

import { relative } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import 'varlock/auto-load';
import { deleteOwnedRun } from './global-teardown';
import { openOwnedTestData } from './utils/owned-test-data';
import { usesLocalTestBackend, waitForConvexUrl } from './utils/convex-url';
import { localConvexStartupBudget } from '@repo/backend/scripts/local-convex-env.ts';
import {
	describeTestServerLog,
	watchTestBackendExit
} from '@repo/backend/scripts/test-backend-exit.ts';
import { resolveSiteUrl } from './utils/site-url';
import { getPreviewBypass } from './utils/preview-bypass';
import { waitForBackendReady, waitForLocalDeploy } from './utils/backend-readiness';

const SITE_URL = resolveSiteUrl();
// Delays before the 2nd and 3rd attempt of an HTTP call (3 attempts total).
const HTTP_RETRY_DELAYS_MS = [2000, 5000];

/**
 * Fetch with retry on network errors and 5xx responses. A cold CF Workers
 * preview can answer the first request with a non-JSON 5xx before the
 * Better Auth handler has warmed up. A 4xx is a real failure and is returned
 * immediately without retrying.
 */
async function fetchWithRetry(url: string, init: RequestInit, label: string): Promise<Response> {
	const totalAttempts = HTTP_RETRY_DELAYS_MS.length + 1;
	for (let attempt = 1; ; attempt++) {
		let response: Response;
		try {
			response = await fetch(url, init);
		} catch (error) {
			if (attempt >= totalAttempts) throw error;
			const delayMs = HTTP_RETRY_DELAYS_MS[attempt - 1]!;
			const message = error instanceof Error ? error.message : String(error);
			console.warn(
				`[Setup]   ${label} network error on attempt ${attempt}/${totalAttempts}, retrying in ${delayMs}ms: ${message}`
			);
			await sleep(delayMs);
			continue;
		}

		if (response.status < 500 || attempt >= totalAttempts) {
			return response;
		}

		const delayMs = HTTP_RETRY_DELAYS_MS[attempt - 1]!;
		console.warn(
			`[Setup]   ${label} got HTTP ${response.status} on attempt ${attempt}/${totalAttempts}, retrying in ${delayMs}ms`
		);
		await sleep(delayMs);
	}
}

/**
 * Provisions the session signing key before the first sign-in starts parallel mints.
 * Better Auth's read-then-create can otherwise produce two keys on a fresh backend.
 * A verifier that cached JWKS between those inserts rejects the newer key until
 * the cache expires. Revalidate at the origin so an old preview's cached key set
 * cannot stand in for provisioning this backend. The request also warms the auth
 * handler, so the workers' single sign-up attempts meet a warm preview.
 */
async function provisionSessionSigningKey(): Promise<void> {
	const response = await fetchWithRetry(
		`${SITE_URL}/api/auth/convex/jwks`,
		{ headers: { ...getPreviewBypass().headers, 'cache-control': 'no-cache' } },
		'Signing key'
	);
	const body: unknown = response.ok ? await response.json().catch(() => undefined) : undefined;
	const hasKey =
		typeof body === 'object' &&
		body !== null &&
		'keys' in body &&
		Array.isArray(body.keys) &&
		body.keys.length > 0;
	if (!hasKey) {
		throw new Error(`Session signing key was not provisioned: HTTP ${response.status}`);
	}
	console.log('[Setup] Session signing key ready');
}

async function deleteKilledRun(ledger: string, convexUrl: string): Promise<void> {
	console.log(`[Setup] Deleting the data of a killed run, listed in ${relative('.', ledger)}`);
	try {
		await deleteOwnedRun(ledger, convexUrl);
	} catch (cause) {
		throw new Error(
			`${cause instanceof Error ? cause.message : String(cause)}\n` +
				'Start with an empty local test backend: RESET_LOCAL_BACKEND=true bun run test:e2e',
			{ cause }
		);
	}
}

async function prepareRun(): Promise<void> {
	const testSecret = process.env.AUTH_E2E_TEST_SECRET;

	if (!testSecret) {
		console.error('[Setup] Error: a deployed backend needs its AUTH_E2E_TEST_SECRET');
		console.error('[Setup] 1. Generate a secret: openssl rand -base64 32');
		console.error('[Setup] 2. Set in Convex: bunx convex env set AUTH_E2E_TEST_SECRET <value>');
		console.error('[Setup] 3. Add to apps/web/.env.test: AUTH_E2E_TEST_SECRET=<value>');
		throw new Error('AUTH_E2E_TEST_SECRET not configured');
	}

	const convexUrl = await waitForConvexUrl();
	if (!convexUrl) {
		console.error('[Setup] Error: PUBLIC_CONVEX_URL not set and no local backend URL found');
		console.error(
			'[Setup] Either set PUBLIC_CONVEX_URL in .env.test or start the dev server first'
		);
		throw new Error('Convex URL not configured');
	}

	const local = usesLocalTestBackend();
	const timeoutMs = localConvexStartupBudget(process.env);
	if (local) await waitForLocalDeploy({ timeoutMs });

	// Gate the first worker's sign-up on real backend readiness (not just the vite port being open).
	await waitForBackendReady(
		convexUrl,
		testSecret,
		local ? { timeoutMs, secretArrivesLate: true } : {}
	);

	await provisionSessionSigningKey();
	const ledger = await openOwnedTestData({ url: convexUrl, local }, (killed) =>
		deleteKilledRun(killed, convexUrl)
	);
	console.log(`[Setup] Ownership ledger ${relative('.', ledger)} ready`);
}

async function globalSetup() {
	if (!usesLocalTestBackend()) return prepareRun();

	const exited = Promise.withResolvers<never>();
	let onExit = (error: string) => exited.reject(new Error(error));
	const stopWatching = watchTestBackendExit((error) => onExit(error));
	await Promise.race([prepareRun(), exited.promise]).catch((cause) => {
		const message = cause instanceof Error ? cause.message : String(cause);
		throw new Error(`${message}\n${describeTestServerLog()}`, { cause });
	});

	// SIGINT is Playwright's graceful stop: the run ends as interrupted, with its
	// reports written and both teardowns run. Emitting it reaches Playwright's
	// handler on every platform; a self-sent signal terminates Windows processes.
	onExit = (error) => {
		console.error(`[E2E] ${error.split('\n', 1)[0]}`);
		console.error('[E2E] Stopping the run, because every later test would fail against it.');
		console.error(`[E2E] ${describeTestServerLog()}`);
		process.emit('SIGINT');
	};
	return stopWatching;
}

export default globalSetup;
