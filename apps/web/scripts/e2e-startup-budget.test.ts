// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const backend = vi.hoisted(() => ({
	local: true,
	reportExit: undefined as ((error: string) => void) | undefined
}));

vi.mock('varlock/auto-load', () => ({}));
vi.mock('../e2e/utils/site-url', () => ({ resolveSiteUrl: () => 'https://preview.example.com' }));
vi.mock('../e2e/utils/convex-url', () => ({
	waitForConvexUrl: async () => 'http://127.0.0.1:4320',
	usesLocalTestBackend: () => backend.local
}));
vi.mock('../e2e/utils/backend-readiness', () => ({
	waitForBackendReady: vi.fn(),
	waitForLocalDeploy: vi.fn()
}));
vi.mock('../e2e/utils/preview-bypass', () => ({ getPreviewBypass: () => ({ headers: {} }) }));
vi.mock('../e2e/utils/owned-test-data', () => ({
	openOwnedTestData: async () => 'test-run'
}));
vi.mock('@repo/backend/scripts/test-backend-exit.ts', () => ({
	describeTestServerLog: () => 'Server log: .convex/.test-server.log. Its last lines:\nthe cause',
	watchTestBackendExit: (onExit: (error: string) => void) => {
		backend.reportExit = onExit;
		return () => {};
	}
}));

import globalSetup from '../e2e/global-setup';
import { waitForBackendReady } from '../e2e/utils/backend-readiness';

const waitedMs = () => vi.mocked(waitForBackendReady).mock.lastCall?.[2]?.timeoutMs;

beforeEach(() => {
	backend.local = true;
	vi.stubEnv('AUTH_E2E_TEST_SECRET', 'test-secret');
	vi.stubEnv('LOCAL_CONVEX_DEPLOY_TIMEOUT_MS', undefined);
	vi.stubGlobal('fetch', async () => Response.json({ keys: [{ kid: 'key', kty: 'RSA' }] }));
	vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.clearAllMocks();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

it('waits for the local backend past its start and its deploy', async () => {
	await globalSetup();
	expect(waitedMs()).toBeGreaterThan(60_000 + 180_000);
});

it('waits longer when the deploy may take longer', async () => {
	vi.stubEnv('LOCAL_CONVEX_DEPLOY_TIMEOUT_MS', '900000');
	await globalSetup();
	expect(waitedMs()).toBeGreaterThan(60_000 + 900_000);
});

it('keeps the default wait for a deployed backend', async () => {
	backend.local = false;
	vi.stubEnv('LOCAL_CONVEX_DEPLOY_TIMEOUT_MS', '900000');
	await globalSetup();
	expect(waitedMs()).toBeUndefined();
});

it('ends the wait for the backend once the server exited', async () => {
	vi.mocked(waitForBackendReady).mockImplementationOnce(() => new Promise(() => {}));
	const setup = globalSetup();
	backend.reportExit?.('The test server exited with code 1');

	await expect(setup).rejects.toThrow(/exited with code 1\n.*\.test-server\.log.*\nthe cause/);
});

it('shows the server log when the setup fails before the exit is known', async () => {
	vi.mocked(waitForBackendReady).mockRejectedValueOnce(new Error('connect ECONNREFUSED'));

	await expect(globalSetup()).rejects.toThrow(/ECONNREFUSED\n.*\.test-server\.log.*\nthe cause/);
});

it('shows no server log for a deployed backend', async () => {
	backend.local = false;
	vi.mocked(waitForBackendReady).mockRejectedValueOnce(new Error('connect ECONNREFUSED'));

	await expect(globalSetup()).rejects.toThrow(/^connect ECONNREFUSED$/);
});
