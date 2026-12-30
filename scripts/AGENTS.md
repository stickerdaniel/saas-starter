# Scripts, guards, and deployment guidance

## Script portability

All scripts must work on macOS, Linux, and Windows. Use TypeScript executed by Bun for non-trivial logic. Avoid Bash-specific syntax and `sh -c`. Use `bun-tasks` when independent commands may run to completion; use a TypeScript orchestrator when one child exiting must terminate its peers.

Windows Job Object ownership is the platform exception: keep orchestration in TypeScript and isolate required PowerShell 5.1/C# interop in the Windows launcher.

## Validation

`bun scripts/static-checks.ts <changed files...>` is the primary targeted validation command.

Root `AGENTS.md` decides whether a fix earns a regression guard and which mechanism carries it. Two mappings are specific to this scope:

- environment requirement → Varlock schema
- security header → server hook/config plus a response test

A test that `windows-process-lifecycle.yml` runs from `vitest.tooling.config.ts` must not load `apps/web/vite.config.ts`, directly or through `svelte-kit sync`: the application config bootstraps Varlock, and a swallowed failure there ends in `env_invalid`. Sync with a minimal `--config` instead.

A script or test that can run beside a static-check run and runs `svelte-kit sync`, or a short-lived Vite or Vitest process, in this checkout wraps it in `withSvelteKitSyncLock` (or `withSvelteKitSyncLockSync`) from `apps/web/scripts/svelte-kit-sync-lock.ts`: every sync deletes and rewrites the root route's generated types, so a concurrent sync of the same checkout can fail with ENOENT. Never hold the lock for a long-lived process such as a dev server; every static-check run would wait on it, and a holder older than any real sync is reclaimed.

A test that creates source files writes them into a private checkout from `packages/tooling/src/private-checkout.ts`, or into a tree under `tmpdir()` when it needs no checkout. Whole-tree checks that a concurrent run starts read every file in the shared checkout. Only its `scratch/` takes throwaway files.

Route content, configuration, and generated assets belong in Vitest or an artifact test. Playwright covers deployed response behavior and load-bearing user flows.

Tests and checks should name the invariant, not mirror a current file list unless that file relationship is itself the contract.

## Deployment

Deployment is push-driven through `.github/workflows/deploy.yml` and the stack in `infra/`. With the repository variable `DEPLOY_STAGING` set, a push to `main` deploys staging, and `.github/workflows/promote.yml` puts a commit live.

Of the schema items, only `RUNTIME_ITEMS` in `apps/web/scripts/release/deploy-env.ts` reach the Worker. Never embed resolved sensitive values into the Worker bundle; keep the Varlock secret-stripping guard intact.

## Environment tooling

- `varlock load` validates resolved configuration.
- `varlock run -- <cmd>` executes with validation and redaction.
- `varlock codegen` regenerates SvelteKit environment types.
- `varlock codegen --path .env-convex.schema` regenerates Convex environment types.
- `varlock scan` checks for leaked values of the local env files. It finds nothing when no env file holds a value.

## Secret scan

`scripts/secret-scan.ts` finds credentials by pattern, for the pre-commit hook and the `Secret Scan` workflow. The hook runs it before `bun install`, so it imports built-in modules only. Every way to end without a finished scan exits non-zero.

A test builds an invented credential at run time. An entry in `.betterleaksignore` is a suppression and needs a human's approval.

Keep the hook at `.husky/_/pre-commit`: older branches install husky, which points the shared `core.hooksPath` there.

## Generated assets

`bun run --filter @repo/web generate:logos` derives raster/email icons from `apps/web/static/logo.svg`. After changing the logo, run it and commit the result; `apps/web/scripts/generate-logos.test.ts` fails while they differ. Do not edit generated logo files independently.

`bun run --filter @repo/web generate:desk-computer` writes `apps/web/src/lib/components/desk-computer/desk-computer.svg` from `apps/web/scripts/desk-computer/`. To change the figure, edit the geometry there, run the command and commit the result; `apps/web/scripts/generate-desk-computer.test.ts` fails while they differ.

Locale-derived configuration is updated with `bun run --filter @repo/web i18n:sync` and guarded by `apps/web/scripts/prerender-sync.test.ts`.
