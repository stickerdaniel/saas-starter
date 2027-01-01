# End-to-end test guidance

`apps/web/e2e/properties/` belongs to the property runner (`bun run --filter @repo/web test:properties`), a discovery tool on the local `dev:test` stack. The rules below that name the deployed backend, the worker accounts, the ownership ledger, deterministic tests and `bun run --filter @repo/web test:e2e` govern the Playwright suite. The isolation and selector rules govern both.

## What belongs here

Every step here is charged to the whole repository. On CI each Playwright run uses four workers against one shared preview Convex backend (local runs use one), a failing E2E run turns `required`, the only required check on `main`, red, and against a CF preview each Playwright step pays a round trip: measured in the traces at roughly 2s to resolve a locator and 3s to dispatch a click. What the suite spends is steps, so a spec costs whatever its interactions cost, however few tests it declares.

- A test earns a place here when its failure needs a real browser **and** a deployed backend to appear at all: sign-up and sign-in, entitlement and payment, gates and redirects, prerender and preview-bypass paths, anything whose breakage would be silent in production.
- A deployed failure that needs no browser earns a request-only spec here instead, driven by Playwright's `request` fixture: adapter output, response headers, edge caching, discovery documents. It is the cheaper form and the right one whenever no page has to open.
- Whatever one layer can answer belongs to that layer. Component behaviour, CSS, copy, pure logic, and Convex function behaviour belong at an earlier level of the root [Regression guards](../../../AGENTS.md#regression-guards) order: a type, a lint rule, a unit test or a component test.
- "A unit test cannot reach it" is on its own no reason to spend a browser on it. Weigh what the defect costs a user against two to three seconds on every future merge. A one-pixel offset in a press state loses that trade; a silent authorization hole wins it.
- Never assert sub-pixel geometry, computed styles read after a transition, or a row count that a later assertion then indexes. Each of those reads as a precise check and is really a race against layout, the animation clock, or a query that has not resolved yet.
- A spec that regularly spends more than half its budget gets an explicit `test.describe.configure({ timeout })` carrying the measured numbers. Raising the suite default instead hides the cost in every other spec.

## How to write them

- Justify the deployment before writing the spec, in the PR body or a comment on the spec: `Cheaper layers rejected because: <the browser or deployed behavior they cannot reach>`. A spec that opens a page also says why a request-only check cannot reach it.
- Run `bun run --filter @repo/web test:e2e` after every E2E change.
- Local runs use isolated deterministic ports and an isolated local Convex backend; CI and `E2E_OVERRIDE_SITE_URL` target a deployed site instead. Do not point them at a developer's cloud deployment.
- The local test backend gives a function 5 s of wall time, CPU wait included, so `Function execution timed out` on a host whose load average exceeds its core count is host contention; rerun on an idle host or in CI before reading it as a product failure. Convex Cloud keeps 1 s, so a function between 1 and 5 s passes locally and fails against a Cloudflare preview.
- One checkout runs one test server. `bun run dev` may stay up beside `playwright test`, but a second `playwright test`, or one beside `bun run --filter @repo/web dev:test`, ends with `http://localhost:<port> is already used`: stop the first, or run the suite from another worktree.
- Sign in as the worker's own accounts from the `workerAccounts` fixture (`apps/web/e2e/utils/test.ts`) rather than introducing production bypasses.
- A spec that reads data other specs write without an owner filter (an unfiltered list, a global count or a global ordering) belongs to `chromium-serial` in `apps/web/playwright.config.ts`, which runs after every writing project.
- Record every account, recipient, anonymous support ID and test-only fixture in `apps/web/e2e/utils/owned-test-data.ts` before the write that creates it. Global teardown deletes exactly what that ledger lists, so never add a cleanup that sweeps by email suffix or user ID.
- Prefer role, label, and visible-name selectors. Use kebab-case `data-testid` only when semantic selection is unstable.
- Keep tests deterministic: control time/data explicitly, avoid arbitrary sleeps, and assert the user-visible outcome.
- Clean up created data through the existing test helpers. Never set `AUTH_E2E_TEST_SECRET` in production.

When a user flow is a load-bearing contract, encode it here rather than describing the current sequence in documentation.

## Property exploration

- Target the local `dev:test` stack, on a backend the run resets. A preview has provider keys and a backend the suite shares.
- Bound the walk with `--allow-url` and offer a `back` action. The run reports each property's evaluated opportunities, and a run below a minimum is a harness error.
- Land each property with its own planted fault in `e2e/properties/plants/<property>.patch`. A plant run that stops at the first violation passes when the plant's property is among the violations of the first violating state. A plant whose mutation breaks several properties runs to its time limit and passes when its property is among all recorded violations. Give each exclusion its reason beside the code.
- Triage a recorded violation from its trace. A deterministic reproduction confirms a defect and opens its issue. A refuted violation corrects the property, before or after merge, and the corrected property repeats its clean runs and its plant. Rerunning until green is no triage.
- Exit 2 is a recorded violation. Exit 3 is a run voided by a dev server reload: rerun it, no fix needed. Exit 1 is a harness error: read its reason in `summary.json`, fix the harness, and do not count the run. With the reason `dead-end`, `error.log` names the page that offered no action.
- Check a change here with `bun scripts/static-checks.ts <files>`, the scoped types check naming each file and the tooling tests. CI runs `bun run check:reduced-export` on the pull request.
