import { expect, type Page } from '@playwright/test';
import { guardClientErrors, test } from './utils/test';

// Cheaper layers rejected because: the guard is a Playwright fixture, and only
// the runner shows that its teardown fails a test whose body passed. The page
// is static, so no case waits on the deployment.
//
// The guard in e2e/utils/test.ts fails a test at teardown, after its body has
// passed. Each enforcing case therefore first proves its channel reached the
// collector, and only then, as its last statement, declares that the test must
// fail. A broken channel fails the body before that declaration; a missing
// teardown check leaves the declared failure unmet. Both turn the case red.

const MARKER = 'client-error-guard marker';
const DECLARED_FAILURE = 'teardown must reject the unallowed marker';

type GuardedWindow = Window & { __e2eReportClientError: (message: string) => Promise<void> };

async function staticPage(page: Page): Promise<void> {
	await page.setContent('<main>static</main>');
}

async function throwUncaught(page: Page, message: string): Promise<void> {
	const thrown = page.waitForEvent('pageerror');
	await page.evaluate((text) => {
		setTimeout(() => {
			throw new Error(text);
		});
	}, message);
	await thrown;
}

async function reportThroughBinding(page: Page, message: string): Promise<void> {
	await page.evaluate(
		(text) => (window as unknown as GuardedWindow).__e2eReportClientError(text),
		message
	);
}

test('an uncaught page error fails the test', async ({ page, clientErrors }) => {
	await staticPage(page);
	await throwUncaught(page, MARKER);
	expect(clientErrors).toEqual([MARKER]);
	test.fail(true, DECLARED_FAILURE);
});

test('an error reported by the client hook fails the test', async ({ page, clientErrors }) => {
	await staticPage(page);
	await reportThroughBinding(page, MARKER);
	expect(clientErrors).toEqual([MARKER]);
	test.fail(true, DECLARED_FAILURE);
});

test('a context the test builds itself feeds the same guard', async ({ browser, clientErrors }) => {
	const context = await guardClientErrors(
		await browser.newContext({ storageState: { cookies: [], origins: [] } })
	);
	try {
		const page = await context.newPage();
		await staticPage(page);
		await throwUncaught(page, `thrown ${MARKER}`);
		await reportThroughBinding(page, `reported ${MARKER}`);
	} finally {
		await context.close();
	}
	expect(clientErrors).toEqual([`thrown ${MARKER}`, `reported ${MARKER}`]);
	test.fail(true, DECLARED_FAILURE);
});

test.describe('an allowed error', () => {
	test.use({ allowedClientErrors: [/client-error-guard marker/] });

	test('passes', async ({ page, clientErrors }) => {
		await staticPage(page);
		await throwUncaught(page, MARKER);
		await reportThroughBinding(page, MARKER);
		expect(clientErrors).toEqual([MARKER, MARKER]);
	});
});

// Every response comes from page.route on an origin that resolves nowhere, so
// the cases send no request to the deployment.
const GUARD_ORIGIN = 'https://client-error-guard.invalid';
const MISSING =
	'HTTP 404 /_app/immutable/nodes/1.Missing.js content-type=text/javascript cf-ray=8f1d-PDX entry=app.Guard1.js';
const HTML =
	'HTTP 200 /_app/immutable/nodes/2.Html.js content-type=text/html cf-ray=- entry=app.Guard1.js';
const DROPPED = 'failed net::ERR_FAILED /_app/immutable/nodes/3.Dropped.js entry=app.Guard1.js';

async function loadFailingChunks(page: Page, appRequestFailures: string[]): Promise<void> {
	const javascript = { status: 200, contentType: 'text/javascript' };
	await page.route(`${GUARD_ORIGIN}/**`, async (route) => {
		const { pathname } = new URL(route.request().url());
		if (pathname === '/')
			return route.fulfill({
				contentType: 'text/html',
				body: '<script type="module" src="/_app/immutable/entry/app.Guard1.js"></script>'
			});
		if (pathname === '/_app/immutable/entry/app.Guard1.js')
			return route.fulfill({
				...javascript,
				body: [
					"await import('/_app/immutable/chunks/served.js');",
					"await import('/_app/immutable/nodes/1.Missing.js').catch(() => {});",
					"await import('/_app/immutable/nodes/2.Html.js').catch(() => {});",
					"await import('/_app/immutable/nodes/3.Dropped.js').catch(() => {});",
					'document.body.dataset.done = "1";'
				].join('\n')
			});
		if (pathname === '/_app/immutable/chunks/served.js')
			return route.fulfill({ ...javascript, body: 'export {};' });
		if (pathname === '/_app/immutable/nodes/1.Missing.js')
			return route.fulfill({ ...javascript, status: 404, headers: { 'cf-ray': '8f1d-PDX' } });
		if (pathname === '/_app/immutable/nodes/2.Html.js')
			return route.fulfill({ status: 200, contentType: 'text/html', body: '<html></html>' });
		if (pathname === '/next')
			return route.fulfill({
				contentType: 'text/html',
				body: '<script type="module" src="/_app/immutable/nodes/4.Next.js"></script>'
			});
		if (pathname === '/_app/immutable/nodes/4.Next.js')
			return route.fulfill({ ...javascript, status: 404 });
		return route.abort('failed');
	});
	await page.goto(`${GUARD_ORIGIN}/`);
	await expect(page.locator('body[data-done]')).toBeAttached();
	await expect
		.poll(() => [...appRequestFailures])
		.toEqual(expect.arrayContaining([MISSING, HTML, DROPPED]));
}

// `attemptCollector` depends on `allowedClientErrors`, so this override tears
// down after the guard has attached, and sees what the runner reports.
const attachmentsOf = new Map<string, string[]>();
const recordingAttachments = test.extend({
	allowedClientErrors: async ({ allowedClientErrors }, use, testInfo) => {
		await use(allowedClientErrors);
		attachmentsOf.set(
			testInfo.title,
			testInfo.attachments
				.filter(({ name }) => name === 'failed-app-requests')
				.map(({ body }) => String(body))
		);
	}
});

const PASSING = "a failed /_app/ request is recorded with the page's app entry";
const FAILING = 'a failing attempt attaches its failed /_app/ requests';

test('a navigation starts a page without an app entry', async ({ page, appRequestFailures }) => {
	await loadFailingChunks(page, appRequestFailures);
	await page.goto(`${GUARD_ORIGIN}/next`);
	await expect
		.poll(() => [...appRequestFailures])
		.toContain(
			'HTTP 404 /_app/immutable/nodes/4.Next.js content-type=text/javascript cf-ray=- entry=-'
		);
});

test.describe.serial('the failed-app-requests attachment', () => {
	recordingAttachments(PASSING, async ({ page, appRequestFailures }) => {
		await loadFailingChunks(page, appRequestFailures);
	});

	recordingAttachments(FAILING, async ({ page, appRequestFailures, clientErrors }) => {
		await loadFailingChunks(page, appRequestFailures);
		await reportThroughBinding(page, MARKER);
		expect(clientErrors).toEqual([MARKER]);
		test.fail(true, DECLARED_FAILURE);
	});

	test('reaches the runner from the failing attempt alone', () => {
		expect(attachmentsOf.get(PASSING)).toEqual([]);
		const [attachment, ...others] = attachmentsOf.get(FAILING) ?? [];
		expect(others).toEqual([]);
		expect(attachment?.split('\n')).toEqual(expect.arrayContaining([MISSING, HTML, DROPPED]));
	});
});

// The guard must not pull a browser into tests that only use `request`.
const withoutBrowser = test.extend({
	browser: [
		async ({ browserName }, _use) => {
			throw new Error(`a request-only test resolved the ${browserName} browser fixture`);
		},
		{ scope: 'worker' }
	]
});

withoutBrowser(
	'a request-only test starts no browser',
	async ({ request, clientErrors, appRequestFailures }) => {
		expect(request).toBeDefined();
		expect(clientErrors).toEqual([]);
		expect(appRequestFailures).toEqual([]);
	}
);
