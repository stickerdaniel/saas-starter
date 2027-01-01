# Development

The tooling that keeps parallel work, checks, and agent-written changes safe.

## Regression guards

The same mistakes kept showing up across repos. In addition to giving agents good patterns to copy, the codebase enforces its own rules. A recurring bug earns a guard only when the correct path was non-obvious and the mistake remains writable. CI requires every human-authored PR with a conventional `fix` title to include a `Regression guard:` verdict; bot PRs are exempt. The accepted guard fires at the earliest useful point, which can be a type, lint rule, static check, focused test, or targeted instruction.

The full decision rule and the order of mechanisms live in the [Regression guards section of `AGENTS.md`](../AGENTS.md#regression-guards).

## Worktrees

Each worktree gets its own isolated Convex backend, port, and auth secret via [convex-vite](https://github.com/stickerdaniel/convex-vite). The first local run downloads the pinned Convex backend once into `~/.convex-vite/backends`; later runs start offline. Run `bun run worktree feature/dark-mode --open-editor cursor` (or `code`) to create one with all local env vars copied over, or use the VS Code task. Work on multiple features in parallel without stepping on each other.

## Type-Safe Environment Variables

[varlock](https://github.com/nickreese/varlock) validates env vars against two schemas and generates TypeScript types from them. `apps/web/.env.schema` covers SvelteKit (Vite), `packages/backend/.env-convex.schema` covers the Convex backend. If a required variable is missing or mistyped, you find out before the app starts.

## Pre-Commit Hooks

A Git hook checks each commit you make with `git commit`. Git runs no hook for a merge, cherry-pick or revert without a conflict, nor for any commit of a rebase, so there the scan on GitHub is the first one. `scripts/secret-scan.ts` first refuses staged credentials, which it finds by pattern with [Betterleaks](https://github.com/betterleaks/betterleaks). `scripts/secret-scan.toml` adds patterns for Convex, Autumn and Microsoft Entra keys. After a merge conflict the hook scans what your resolution adds to the merge Git makes on its own, which needs Git 2.38. An older Git scans everything the merged branch added. It needs Bun but no packages, so it also runs in a worktree before `bun install`. The first commit downloads the pinned scanner into `~/.cache/betterleaks`. In a worktree without packages the hook then skips the remaining checks and says so.

With packages installed, `static-checks:staged` runs spell checking, the English prose policy, banned pattern detection (catches deprecated Tailwind tokens, bare `animate-spin`, and similar issues), Prettier, ESLint, and oxlint on staged files only. `varlock scan` then looks for the values of your local env files in the staged changes.

`bun install` and `bun run dev` set `core.hooksPath` to the committed folder `.husky/_`. In a project the CLI created, run `bun run prepare` after the first commit, because the install ran before the repository existed. With the hook, the first commit checks every file of the project and can take minutes. All worktrees of a clone share this setting, and branches from before this folder was committed install husky, which sets the same path. A worktree on such an older branch has no hook until `bun install` ran in it.

The workflow `Secret Scan` repeats the scan on GitHub for each commit of a pull request and of a push to `main`, including the commit messages, so it also finds a credential that a later commit removed. For an invented credential in a test, build the value at run time. A value that has to stay needs a human's approval: its fingerprint goes into `.betterleaksignore`, one per line, and `printf '%s' '<value>' | betterleaks fingerprint` prints it. The [decision record](decisions/2026-12-30-secret-scan.md) explains the choice of scanner.

## Dead Code Detection

[Knip](https://knip.dev/) is configured for SvelteKit file-system routing and Convex backend entry points. It catches unused exports, stale dependencies, and orphaned files so the codebase stays clean. When the project includes the test suite, the unit test `scripts/convex-usage.test.ts` fails when a function in the Confect spec has no `api`, `internal` or Confect `refs` reference outside tests and e2e specs, unless `packages/backend/confect/__goldens__/unused-functions.json` lists it. A run of `bun scripts/static-checks.ts` over named files of `apps/web` or `packages/backend` includes this test. Knip runs after the lint group of `bun scripts/static-checks.ts`, and `--scope knip` runs it alone, so the pre-push file run and CI's Knip job fail on an orphaned file, an unlisted import, or a dependency nothing uses. Unused exports and exported types stay warnings because barrel re-exports and schema types are API surface. The pre-commit hook skips Knip because it reads the whole working tree.

## Local Production Build

A production build contains the address of its Convex backend, so support chat and sign-in work only when that backend runs. In a project that includes the test suite, start the backend of the test stack first. `PORTLESS_SITE_URL` makes it accept sign-ins from the address of the finished build:

```bash
PORTLESS_SITE_URL=http://localhost:4173 bun run --filter @repo/web dev:test
```

Once it prints `Backend ready`, build and serve in a second terminal. The backend has written its two addresses to `apps/web/.convex`:

```bash
cd apps/web
PUBLIC_CONVEX_URL=$(cat .convex/.test-backend-url) PUBLIC_CONVEX_SITE_URL=$(cat .convex/.test-site-url) bun run build
bun run preview
```

Open `http://localhost:4173` and keep the first terminal running. You can sign in with the seeded admin from [Getting started](getting-started.md). Each start of the backend picks new ports, so build again after a restart.

## Bundle Analysis

Run `ANALYZE=true bun run --filter @repo/web build` to generate a treemap with gzip and brotli sizes. Helps you spot bloat before it reaches production.

## Svelte DevTools

`bun run dev` adds the [Svelte DevTools](https://github.com/sveltejs/vite-devtools-svelte) to the Vite DevTools dock and serves them standalone at `/.svelte-devtools/`. The dock starts hidden; `Shift+Alt+D` reveals it, and the browser keeps it shown on later visits. Its first use asks for a one-time code the dev server prints. The `svelte-devtools` entry in `.mcp.json` gives agents the same data while `bun run dev` runs. `bun run --filter @repo/web dev:test`, Vitest and builds leave both plugins off.

## VS Code Integration

Dev server, static checks, i18n sync, email build, and worktree creation are all available as VS Code tasks via `Run Task` (`Cmd/Ctrl+Shift+P`).

## Dependency Automation

Renovate groups non-major updates into a single PR and creates separate PRs for packages that tend to ship breaking changes (Better Auth, AI SDK, ESLint), so upgrades are easier to review.

## Email Development

HTML email templates are Svelte components compiled to inline HTML on `postinstall` and during builds. `bun run --filter @repo/emails build:emails` renders each HTML template with mock data. When the project includes the test suite, the snapshot test `packages/emails/src/__tests__/email-snapshots.test.ts` catches any unexpected markup change.
