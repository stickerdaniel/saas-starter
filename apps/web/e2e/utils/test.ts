// The `test` every E2E spec imports; ESLint rejects the raw Playwright runner.
//
// Client errors. A test attempt fails when a page it drives raises a client
// error the test did not allow: an uncaught exception (`pageerror`), or an
// error SvelteKit's client `handleError` reports through the
// `__e2eReportClientError` binding (src/lib/monitoring/e2e-client-error.ts).
//
// The same contexts record every `/_app/` request that failed or answered with
// an error status or, for a `.js` file, with no JavaScript MIME type, and the
// distinct app entry files they requested, in the order first seen. A failed
// attempt with such a request gets these lines as the attachment
// `failed-app-requests`, ending with `app entries requested: <names>`, and a
// client-error failure also in its message; a passing attempt gets neither.
//
// The `context` fixture is instrumented only when a test asks for it, so
// request-only tests still never launch a browser. A context the test builds
// itself with `browser.newContext()` goes through `guardClientErrors` before
// its first page.
//
// A test that provokes an error on purpose names it, with a reason:
//
//   // The offline banner is the behaviour under test.
//   test.use({ allowedClientErrors: [/Failed to fetch/] });
//
// e2e/public-client-error-guard.spec.ts proves each channel, the request
// record, the allowance and the browser-free request path.
//
// Worker accounts. A project that sets `signedInAs` gives each worker process
// its own user ("E2E Test User") and admin, so no two workers share a session,
// an upload budget or a support history. The worker creates both on first use
// (locally, before its first test), signs each in through the form and saves the browser state; every context then
// starts signed in as the `signedInAs` account with the app tour completed. A spec reads the credentials
// from `workerAccounts`, and an explicit `test.use({ storageState })` still
// wins, so anonymous specs stay anonymous:
//
//   test.use({ storageState: { cookies: [], origins: [] } });
//   test('...', async ({ page, workerAccounts }) => {
//     await signInAsTestUser(page, workerAccounts.user);
//   });
//
// Projects without `signedInAs` (public, no-auth, signout) never provision.

import {
	test as base,
	expect,
	type Browser,
	type BrowserContext,
	type Page,
	type WorkerInfo
} from '@playwright/test';
import { createTestAccount, runnerSecrets, signInAsTestUser } from './auth';
import { ownedRunId, ownTestEmail } from './owned-test-data';
import { completeAppTour } from './tour';
import {
	appEntryName,
	failedAppRequest,
	formatAppRequests,
	suspectAppResponse
} from './request-evidence';
import type { AccountRole, WorkerAccount, WorkerAccounts } from './types';

type AttemptCollector = {
	clientErrors: string[];
	appRequestFailures: string[];
	appEntries: Set<string>;
};

type ClientErrorFixtures = {
	/** Messages of client errors this test provokes on purpose. */
	allowedClientErrors: RegExp[];
	attemptCollector: AttemptCollector;
	/** Messages collected during the current attempt, in arrival order. */
	clientErrors: string[];
	appRequestFailures: string[];
};

export type WorkerAccountOptions = {
	/** The worker account every context starts as; null provisions nothing. */
	signedInAs: AccountRole | null;
};

type WorkerAccountFixtures = WorkerAccountOptions & {
	/** Both accounts when `signedInAs` is set, otherwise null. */
	provisionedAccounts: WorkerAccounts | null;
	/** This worker's user and admin; only projects that set `signedInAs` have them. */
	workerAccounts: WorkerAccounts;
};

// A worker runs one test at a time, so the running attempt's collector can sit
// in module state, where `guardClientErrors` reaches it without a fixture.
let activeCollector: AttemptCollector | null = null;

function newCollector(): AttemptCollector {
	return { clientErrors: [], appRequestFailures: [], appEntries: new Set() };
}

function recordAppRequests(context: BrowserContext, collector: AttemptCollector): void {
	const record = (line: string | null) => {
		if (line) collector.appRequestFailures.push(line);
	};
	context.on('request', (request) => {
		const name = appEntryName(request.url());
		if (name) collector.appEntries.add(name);
	});
	context.on('response', (response) => record(suspectAppResponse(response)));
	context.on('requestfailed', (request) => record(failedAppRequest(request)));
}

async function collectInto(context: BrowserContext, collector: AttemptCollector): Promise<void> {
	await context.exposeBinding('__e2eReportClientError', (_source, message: string) => {
		collector.clientErrors.push(message);
	});
	const listen = (page: Page) =>
		page.on('pageerror', (error) => collector.clientErrors.push(error.message));
	context.pages().forEach(listen);
	context.on('page', listen);
	recordAppRequests(context, collector);
}

function withAppRequestFailures(message: string, collector: AttemptCollector): string {
	const { appRequestFailures, appEntries } = collector;
	return appRequestFailures.length
		? `${message}\nFailed /_app/ requests:\n${formatAppRequests(appRequestFailures, appEntries, runnerSecrets())}`
		: message;
}

/**
 * Feeds the client errors of a context the test created itself into the
 * running attempt's guard. Call it on the new context before its first page.
 */
export async function guardClientErrors(context: BrowserContext): Promise<BrowserContext> {
	if (!activeCollector) {
		throw new Error('guardClientErrors needs a running test; beforeAll and global setup have none');
	}
	await collectInto(context, activeCollector);
	return context;
}

/**
 * Signs one account in through the form and saves its browser state. No test
 * attempt runs yet, so the context carries its own client-error collector and
 * the sign-in fails when any page error reached it.
 */
const SIGN_IN_TIMEOUT_MS = 90_000;

async function saveSignedInState(browser: Browser, account: WorkerAccount, workerInfo: WorkerInfo) {
	const { baseURL, extraHTTPHeaders } = workerInfo.project.use;
	const collector = newCollector();
	const context = await browser.newContext({
		baseURL,
		extraHTTPHeaders,
		storageState: { cookies: [], origins: [] }
	});
	// A context outside a test gets Playwright's 30 s defaults, not the test's
	// budget. The first sign-in of a run pays the cold route compile, so it gets
	// the 90 s the setup projects had.
	context.setDefaultTimeout(SIGN_IN_TIMEOUT_MS);
	try {
		await collectInto(context, collector);
		await signInAsTestUser(await context.newPage(), account);
		await completeAppTour(context.request);
		await context.storageState({ path: account.storageState });
	} catch (error) {
		if (!collector.appRequestFailures.length) throw error;
		throw new Error(withAppRequestFailures(String(error), collector), {
			cause: error
		});
	} finally {
		await context.close();
	}
	expect(
		collector.clientErrors,
		withAppRequestFailures(`Client errors while signing in ${account.email}`, collector)
	).toEqual([]);
}

async function provisionWorkerAccounts(
	browser: Browser,
	workerInfo: WorkerInfo
): Promise<WorkerAccounts> {
	const runId = ownedRunId();
	if (!runId) throw new Error('Worker accounts need the run that global setup opens');
	const account = (role: AccountRole, name: string): WorkerAccount => ({
		email: `test-${role}-${runId}-w${workerInfo.workerIndex}@e2e.example.com`,
		password: 'TestPassword123!',
		name,
		storageState: `e2e/.auth/w${workerInfo.workerIndex}-${role}.json`
	});
	// upgrade-checkout-confirmation.spec.ts expects the user's display name.
	const accounts: WorkerAccounts = {
		user: account('user', 'E2E Test User'),
		admin: account('admin', 'E2E Test Admin')
	};
	// Both emails are in the ledger before the first request, so a worker killed
	// at any point after this still leaves them for global teardown.
	ownTestEmail(accounts.user.email, 'userEmails');
	ownTestEmail(accounts.admin.email, 'userEmails');
	ownTestEmail(accounts.admin.email);
	await createTestAccount(accounts.user);
	await createTestAccount(accounts.admin, 'admin');
	await saveSignedInState(browser, accounts.user, workerInfo);
	await saveSignedInState(browser, accounts.admin, workerInfo);
	return accounts;
}

export const test = base.extend<ClientErrorFixtures, WorkerAccountFixtures>({
	allowedClientErrors: [[], { option: true }],
	attemptCollector: [
		async ({ allowedClientErrors }, use, testInfo) => {
			const collector = newCollector();
			activeCollector = collector;
			await use(collector);
			activeCollector = null;

			const unexpected = collector.clientErrors.filter(
				(message) => !allowedClientErrors.some((pattern) => pattern.test(message))
			);
			const failed = unexpected.length > 0 || testInfo.status !== testInfo.expectedStatus;
			if (failed && collector.appRequestFailures.length) {
				await testInfo.attach('failed-app-requests', {
					body: formatAppRequests(
						collector.appRequestFailures,
						collector.appEntries,
						runnerSecrets()
					),
					contentType: 'text/plain'
				});
			}
			expect(
				unexpected,
				withAppRequestFailures(
					'Unexpected client errors. Fix them, or allow a deliberately provoked one with allowedClientErrors.',
					collector
				)
			).toEqual([]);
		},
		{ auto: true }
	],
	clientErrors: async ({ attemptCollector }, use) => await use(attemptCollector.clientErrors),
	appRequestFailures: async ({ attemptCollector }, use) =>
		await use(attemptCollector.appRequestFailures),
	// Depends on `attemptCollector`, so Playwright tears the context down first
	// and errors raised while its pages close still reach the check above.
	context: async ({ context, attemptCollector }, use) => {
		await collectInto(context, attemptCollector);
		await use(context);
	},
	signedInAs: [null, { scope: 'worker', option: true }],
	provisionedAccounts: [
		// Every test resolves this, request-only and public ones included, so it
		// launches a browser of its own only when it provisions, instead of
		// depending on the worker's `browser` fixture.
		async ({ playwright, browserName, signedInAs }, use, workerInfo) => {
			if (!signedInAs) return await use(null);
			// Without arguments, launch uses the project's launch options, as the
			// `browser` fixture does.
			const browser = await playwright[browserName].launch();
			let accounts: WorkerAccounts;
			try {
				accounts = await provisionWorkerAccounts(browser, workerInfo);
			} finally {
				await browser.close();
			}
			await use(accounts);
		},
		// Two sign-ups and two form sign-ins. Locally the first sign-in pays the
		// cold route compile: observed 2026-10-15, the sign-in HTML arrived after
		// 25.7 s, and /app compiles next. Each sign-in gets SIGN_IN_TIMEOUT_MS, the
		// 90 s it had as a setup project. Locally every worker provisions before its
		// first test, so a spec that signs in anonymously inside its own 30 s budget
		// never meets that compile.
		{ scope: 'worker', timeout: 180_000, auto: !process.env.CI }
	],
	workerAccounts: [
		async ({ provisionedAccounts }, use) => {
			if (!provisionedAccounts)
				throw new Error('workerAccounts exists only in projects that set signedInAs');
			await use(provisionedAccounts);
		},
		{ scope: 'worker' }
	],
	// Every test resolves this through Playwright's context options, so the
	// `signedInAs` projects provision on their first test. A spec's own
	// `test.use({ storageState })` replaces this fixture and stays anonymous.
	storageState: async ({ storageState, signedInAs, provisionedAccounts }, use) => {
		await use(
			signedInAs && provisionedAccounts
				? provisionedAccounts[signedInAs].storageState
				: storageState
		);
	}
});
