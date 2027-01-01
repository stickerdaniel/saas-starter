import {
	defineConfig,
	devices,
	type PlaywrightTestOptions,
	type PlaywrightWorkerOptions,
	type Project
} from '@playwright/test';

/**
 * Load environment variables via Varlock schema
 * VARLOCK_ENV=test is set by the test:e2e script to load .env.test
 */
import 'varlock/auto-load';
import { usesLocalTestBackend } from './e2e/utils/convex-url';
import { getPreviewBypass } from './e2e/utils/preview-bypass';
import { resolveSiteUrl, TEST_VITE_PORT } from './e2e/utils/site-url';
import type { WorkerAccountOptions } from './e2e/utils/test';
import { portlessOwnsPort } from './scripts/dev-ports';
import { provideLocalTestSecret } from './scripts/local-test-secret';

if (usesLocalTestBackend()) provideLocalTestSecret();

// CI: tests run against actual preview deployment (PUBLIC_SITE_URL set by workflow).
// Local default: forced to the test vite port spawned by `bun run dev:test`.
// E2E_OVERRIDE_SITE_URL: explicit escape hatch — point tests at a developer-managed
// deployment (CF preview, staging, etc.) and skip the local dev:test webServer.
// See e2e/utils/site-url.ts for why PUBLIC_SITE_URL is deliberately ignored locally.
const baseURL = resolveSiteUrl();
const isCI = !!process.env.CI;
const workers = isCI ? 4 : 1;
const lane = process.env.E2E_LANE || 'full';
if (!['full', 'public', 'exclusive'].includes(lane))
	throw new Error('E2E_LANE must be full, public or exclusive');
if (
	lane !== 'public' &&
	process.argv.some((arg) => arg === '--shard' || arg.startsWith('--shard='))
) {
	throw new Error(
		'Native sharding requires E2E_LANE=public; backend-mutating tests must stay exclusive'
	);
}
if (
	process.argv.some(
		(arg) => arg === '--workers' || arg === '-j' || /^(--workers=|-j[0-9])/.test(arg)
	)
) {
	throw new Error('Worker overrides are unsafe for the shared E2E backend');
}
const hasOverrideUrl = !!process.env.E2E_OVERRIDE_SITE_URL;

// Preview bypass headers for preview deployments behind Cloudflare Access
const bypass = getPreviewBypass();

// A spec that reads data other specs write without an owner filter belongs here:
// the global recipient list, the deployment-wide OAuth registration limit that
// one test uses up, and the unfiltered users list with its native cursor. These
// run in chromium-serial after every writing project has finished, and no other
// project lists them.
const serialSpecs = [
	'**/users-native-cursor-reload.spec.ts',
	'**/admin-settings.spec.ts',
	'**/admin-settings-table.spec.ts',
	'**/oauth-registration-limit.spec.ts'
];
type E2EProject = Project<PlaywrightTestOptions, PlaywrightWorkerOptions & WorkerAccountOptions>;

export default defineConfig<object, WorkerAccountOptions>({
	testDir: 'e2e',
	/* Wait for the backend and open the run's ownership ledger */
	globalSetup: lane === 'public' ? undefined : './e2e/global-setup.ts',
	/* Clean up test data after all tests complete. A job that destroys its backend
	 * after the run sets E2E_DISPOSABLE_BACKEND. */
	globalTeardown:
		lane === 'public' || process.env.E2E_DISPOSABLE_BACKEND === 'true'
			? undefined
			: './e2e/global-teardown.ts',
	/* Run tests in files in parallel */
	fullyParallel: true,
	/* Fail the build on CI if you accidentally left test.only in the source code */
	forbidOnly: isCI,
	grep: process.env.E2E_CLOUDFLARE_ONLY === 'true' ? /@cloudflare/ : undefined,
	/* Retry on CI only */
	retries: isCI ? 2 : 0,
	/* Four workers on CI share one preview Convex backend: each signs in with
	 * accounts of its own (e2e/utils/test.ts), and the specs that read other
	 * specs' rows without an owner filter run in chromium-serial after every
	 * writer. The local dev:test stack keeps one worker. */
	workers,
	/* CI runs against an ephemeral CF preview whose cold start + Convex WebSocket
	 * boot can make a page take >10s to hydrate. Give each test generous headroom
	 * so a slow-but-functional preview does not cascade into auth-setup timeouts.
	 * A local machine under load hydrates as late, so it gets the same limits. */
	timeout: 90_000,
	expect: { timeout: 15_000 },
	/* Reporter to use - auto-open after tests complete */
	reporter: [['html', { open: 'always' }]],
	/* Shared settings for all the projects below */
	use: {
		/* Base URL to use in actions like `await page.goto('/')` */
		baseURL,
		/* Collect trace when retrying the failed test */
		trace: 'on-first-retry',
		/* Preview bypass headers for protected deployments. */
		extraHTTPHeaders: bypass.headers
	},

	/* Configure projects */
	projects: (
		[
			// Tests that need regular user authentication. Every context starts signed
			// in as the worker's own user (e2e/utils/test.ts).
			{
				name: 'chromium',
				use: { ...devices['Desktop Chrome'], signedInAs: 'user' },
				// Public, admin and signout tests have their own authentication requirements.
				testIgnore: [
					'**/unauthenticated-redirect.spec.ts',
					'**/admin-*.spec.ts',
					'**/signout.spec.ts',
					'**/public-*.spec.ts',
					...serialSpecs
				]
			},
			{
				name: 'chromium-public',
				use: { ...devices['Desktop Chrome'] },
				testMatch: '**/public-*.spec.ts'
			},
			// Signout test - signs in to an account of its own, so its logout ends no
			// worker session and every retry starts signed in
			{
				name: 'chromium-signout',
				use: { ...devices['Desktop Chrome'] },
				// Depending on chromium would replay that entire project for targeted
				// signout runs and place it outside Playwright's shard selection.
				testMatch: '**/signout.spec.ts'
			},
			// Admin tests - every context starts signed in as the worker's own admin
			{
				name: 'chromium-admin',
				use: { ...devices['Desktop Chrome'], signedInAs: 'admin' },
				testMatch: '**/admin-*.spec.ts',
				testIgnore: serialSpecs
			},
			// Tests that specifically test unauthenticated behavior
			{
				name: 'chromium-no-auth',
				use: { ...devices['Desktop Chrome'] },
				testMatch: '**/unauthenticated-redirect.spec.ts'
			},
			// Global readers, last in this list. One worker runs the projects in list
			// order. Several workers need the dependencies to start this project only
			// after every writing project has finished; project-level `workers` caps
			// concurrency inside this project alone. Playwright runs a dependency
			// whole, whatever a file filter names, so one worker goes without them.
			{
				name: 'chromium-serial',
				use: { ...devices['Desktop Chrome'], signedInAs: 'admin' },
				testMatch: serialSpecs,
				workers: 1,
				dependencies: workers > 1 ? ['chromium', 'chromium-admin', 'chromium-signout'] : []
			}
		] satisfies E2EProject[]
	).filter(
		(project) =>
			lane === 'full' ||
			(lane === 'public' ? project.name === 'chromium-public' : project.name !== 'chromium-public')
	),

	// Local default: spawn an isolated dev:test stack (separate vite port + Convex backend
	// + state dir). reuseExistingServer is false so we never inherit a backend whose state
	// we don't own. Cold backend boot can take ~60s, hence 90s timeout.
	// CI or E2E_OVERRIDE_SITE_URL: skip — caller manages the deployment under test.
	webServer:
		isCI || hasOverrideUrl
			? undefined
			: {
					command: 'bun scripts/e2e-server.ts',
					// When portless fronts vite, poll the named URL (vite sits behind portless
					// on an internal port); otherwise poll the computed per-project test port.
					...(portlessOwnsPort() ? { url: baseURL } : { port: TEST_VITE_PORT }),
					reuseExistingServer: false,
					timeout: 90000,
					gracefulShutdown: { signal: 'SIGINT', timeout: 10_000 }
				}
});
