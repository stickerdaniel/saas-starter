# End-to-end test guidance

## What belongs here

Every step here is charged to the whole repository. On CI the suite runs four workers against one shared preview Convex backend (local runs use one), `E2E Tests` is a required check on `main`, and against a CF preview each Playwright step pays a round trip: measured in the traces at roughly 2s to resolve a locator and 3s to dispatch a click. What the suite spends is steps, so a spec costs whatever its interactions cost, however few tests it declares.

- A test earns a place here when its failure needs a real browser **and** a deployed backend to appear at all: sign-up and sign-in, entitlement and payment, gates and redirects, prerender and preview-bypass paths, anything whose breakage would be silent in production.
- A deployed failure that needs no browser earns a request-only spec here instead, driven by Playwright's `request` fixture: adapter output, response headers, edge caching, discovery documents. It is the cheaper form and the right one whenever no page has to open.
- Whatever one layer can answer belongs to that layer. Component behaviour, CSS, copy, pure logic, and Convex function behaviour belong at an earlier level of the root [Regression guards](../AGENTS.md#regression-guards) order: a type, a lint rule, a unit test or a component test.
- "A unit test cannot reach it" is on its own no reason to spend a browser on it. Weigh what the defect costs a user against two to three seconds on every future merge. A one-pixel offset in a press state loses that trade; a silent authorization hole wins it.
- Never assert sub-pixel geometry, computed styles read after a transition, or a row count that a later assertion then indexes. Each of those reads as a precise check and is really a race against layout, the animation clock, or a query that has not resolved yet.
- A spec that regularly spends more than half its budget gets an explicit `test.describe.configure({ timeout })` carrying the measured numbers. Raising the suite default instead hides the cost in every other spec.

## How to write them

- Justify the deployment before writing the spec, in the PR body or a comment on the spec: `Cheaper layers rejected because: <the browser or deployed behavior they cannot reach>`. A spec that opens a page also says why a request-only check cannot reach it.
- Run `bun run test:e2e` after every E2E change.
- Tests run against isolated deterministic ports and an isolated local Convex backend. Do not point them at a developer's cloud deployment.
- The local Convex backend counts wall time against its 1 s function limit, CPU wait included. The fixture mutations take 40 to 130 ms, so `Function execution timed out (maximum duration: 1s)` on a host whose load average is above its core count is host contention. Rerun on an idle host or in CI before reading it as a product failure.
- Sign in as the worker's own accounts from the `workerAccounts` fixture (`e2e/utils/test.ts`) rather than introducing production bypasses.
- A spec that reads data other specs write without an owner filter (an unfiltered list, a global count or a global ordering) belongs to `chromium-serial` in `playwright.config.ts`, which runs after every writing project.
- Record every account, recipient, anonymous support ID and test-only fixture in `e2e/utils/owned-test-data.ts` before the write that creates it. Global teardown deletes exactly what that ledger lists, so never add a cleanup that sweeps by email suffix or user ID.
- Prefer role, label, and visible-name selectors. Use kebab-case `data-testid` only when semantic selection is unstable.
- Keep tests deterministic: control time/data explicitly, avoid arbitrary sleeps, and assert the user-visible outcome.
- Clean up created data through the existing test helpers. Never set `AUTH_E2E_TEST_SECRET` in production.

When a user flow is a load-bearing contract, encode it here rather than describing the current sequence in documentation.
