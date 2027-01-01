# AGENTS.md

This repository is a SaaS template built with SvelteKit, Svelte 5, Convex, Better Auth, Autumn, Tolgee, and Bun.

## Scope map

The nearest `AGENTS.md` owns task-specific guidance. Read the relevant file before editing that area:

| Scope                             | Guidance                                                                   |
| --------------------------------- | -------------------------------------------------------------------------- |
| Application code                  | [`apps/web/src/AGENTS.md`](apps/web/src/AGENTS.md)                         |
| Routes, rendering, forms          | [`apps/web/src/routes/AGENTS.md`](apps/web/src/routes/AGENTS.md)           |
| Convex backend                    | [`packages/backend/confect/AGENTS.md`](packages/backend/confect/AGENTS.md) |
| E2E tests in the full template    | `apps/web/e2e/AGENTS.md`                                                   |
| Scripts, deployment, build guards | [`scripts/AGENTS.md`](./scripts/AGENTS.md)                                 |
| Repository documentation          | [`docs/AGENTS.md`](./docs/AGENTS.md)                                       |

Skills hold dependency and workflow tutorials. Use the applicable skill instead of copying its contents into an instruction file.

## Template and fork workflow

### Reporting template bugs from a fork

<!-- DO NOT rename or remove this section when rebranding a fork. These links point to the upstream template repo. -->

Template code and fork-owned code share one tree. Measure whether a change came from the template instead of judging it by eye:

```bash
bun run upstream:report
```

The report keeps every uncertain file visible as `unmeasured`; bootstrap presence and negative text resemblance do not prove fork ownership. An incomplete run exits non-zero. Load `.agents/skills/upstream-report/SKILL.md` to interpret each file, search existing saas-starter issues, and match recent issue style. Ask the human before filing.

### Pulling upstream changes into a fork

<!-- DO NOT rename or remove this section when rebranding a fork. -->

A human starts the `upstream-sync` skill (`.agents/skills/upstream-sync/SKILL.md`) with `bun run upstream:sync`, then reviews `bun run upstream:changes`. When pulling template changes, review every upstream commit by intent with the upstream-sync skill in every creation model; a shared-history merge only moves bytes.

## Global rules

- End PR bodies with `<Job> with <model> (<effort>) in <tool> via <host>.` Link T3 Code to the thread.
  Repeat `<job> with <model> (<effort>)` joined by `and` for each model that did a job.
  Example: `Implemented with Claude Opus 5.5 (xhigh) and reviewed with GPT-6 Pro (max) in Claude Code via [T3 Code](<thread URL>).`
  Effort is the run's reasoning setting. Look it up for each model where the run reports it: the host's thread settings (T3 Code: `modelSelection`), your context, session tools, launch flags, the environment (`$CLAUDE_EFFORT`), a subagent's definition or a handoff's call. A saved default counts only when nothing could override it. Humans are `Human`. Ask for other unknown values.
- English is the default for code, comments, docs, commits, PRs, and chat. User-facing copy is localized; English is the source locale.
- The English policy guard covers authored Markdown/text prose, JS/TS/Svelte comments, JSON/JSONC `description` values, and every string leaf in `packages/product-config/src/i18n/en.json`. Exact registered target-locale files and non-comment localized source assertions are outside this V1 scope. Check an ignored report before publication with `bun scripts/check-english.ts --artifact <path>` or pipe prose to `bun scripts/check-english.ts --stdin-label <label>`.
- A comment states how the code works, how to use it, or a constraint the code cannot show. History, rejected designs and review findings go in the commit message or the PR body; `local/no-history-comment` rejects their literal forms.
- Use Bun, never npm, for project commands.
- Edit the committed `packages/product-config/src/i18n/*.json` files directly. Live Tolgee is an explicit opt-in: `VITE_TOLGEE_API_KEY` enables in-context editing in dev. Deploys never call Tolgee. Leave `i18n:pull`, `i18n:push`, and `i18n:cleanup` unused until a human enables Tolgee sync for the project.
- Scripts must work on macOS, Linux, and Windows. Use TypeScript with Bun for complex scripts and `bun-tasks` for parallel execution; avoid Bash-specific wrappers.
- For current dependency behavior, use the `btca-local` skill and the resource clones registered in `btca.config.jsonc`. Read a clone at the tag of the installed version (`git -C <clone> show <tag>:<path>`), leaving its checked-out branch alone, and read the installed package for anything listed in `patchedDependencies`. Before trusting `node_modules`, check that the installed package's version matches its resolution in `bun.lock`; on a mismatch, run `bun install --frozen-lockfile`.
- A human approves changes to product defaults and new or broadened lint or type suppressions; an automated review cannot approve them.
- When adding a dependency, add its repository to `btca.config.jsonc` and clone it into the btca sandbox after verifying the default branch.

## Effect

`packages/backend/shared/effect/` holds the shared Effect patterns, and `apps/web/src/lib/effect/` the app's client runtime and config. Load `.agents/skills/effect-patterns/SKILL.md` before writing or reviewing Effect code, and read Effect source through the `effect` resource in `btca.config.jsonc` at tag `effect@4.2.1`.

- Import from `effect/<Module>` subpaths. The `effect` barrel is for type-only imports outside the seven leaf modules below.
- `Effect.run*` and `ManagedRuntime.make` run only in the modules the `allow` list of `local/effect-run-boundary` names. Other code returns an Effect.
- Convex queries and mutations run on `MixedScheduler("sync")` and use no timers: no `Effect.sleep`, `Schedule`, `withRetry`, `within`, non-immediate forks or `Stream`. Durable retries and delays stay on `ctx.scheduler`, crons and Workpool.
- Convex actions and the SvelteKit server use the default scheduler, `withRetry`, `within` and the shared tagged errors.
- `(marketing)` routes load no Effect module in their initial JS. `bun run --filter @repo/web build` fails when one does, when a route has no entry in `apps/web/bundle-budget.json`, and, on a build with the public configuration the file records, when a route's gzip JS exceeds its entry plus allowance.
- `errors.ts`, `retry.ts`, `timeout.ts`, `lifetime.ts`, `scheduler.ts`, `clock.ts` and `testing.ts` import only `effect/*`, `convex/values` and each other. Forks copy these seven files as one set.
- The Effect lint rules take `files` globs. A converted directory joins the globs in `eslint.config.js`; there are no baseline files.

## Workflow

Create work that needs a branch or PR in an isolated worktree:

```bash
bun run worktree <type/short-description>
```

The command fetches and branches from remote trunk by default. Worktrees live beside the main checkout under `<repo>.worktrees/`; branch slashes are flattened only in the directory name. Use `--base` for intentional stacks, `--no-fetch` offline, and `--push-remote upstream` when contributing to another configured remote.

Never use `EnterWorktree`. Prefix every later action with the absolute worktree path because command working directories do not persist. Before committing, run `git branch` and confirm the worktree branch. After a merge, run `bun run worktree:prune`; it safely removes confirmed-merged worktrees and branches, fast-forwards a clean local trunk, and installs packages if a lockfile changed.

The pre-commit hook intentionally runs only fast staged lint and the staged secret scan, so commit freely while iterating. Immediately before every push, including after a rebase or CI fix, run `bun scripts/static-checks.ts <all changed files...>` without `--scope` (lint plus types skips knip and the Convex usage check), and do not push unless it passes.

Every change requires the narrowest executable verification that covers the changed behavior and its failure mode. Expand to a broader local suite only when the diff crosses feature or test boundaries, the narrow check exposes wider breakage, or no narrower check provides credible coverage.

For reviews and audits, fetch and inspect `origin/main` rather than the shared main checkout, which may intentionally lag behind. Revalidate every finding against that baseline before reporting or changing code.

### Commit messages

```text
<type>(scope)[!]: <subject>
```

Scope is required when meaningful. Use imperative mood, capitalize the subject, omit the period, and keep it at most 50 characters. Types: `feat`, `fix`, `docs`, `style`, `refactor`, `test`, `chore`, `perf`, `ci`. Link issues with `Resolves: #123` or `See also: #456`.

## Where knowledge belongs

A plan is a PR body. An audit finding is an issue. A rule that earns a guard goes to the earliest mechanism in Regression guards below, starting with a type; a judgement call with no mechanical signature belongs in the nearest `AGENTS.md` or skill. Repository documents are for knowledge code cannot express: rejected alternatives and rationale, external constraints, external-system runbooks, stable domain/editorial vocabulary, and thin navigation maps.

Never preserve current symbols, signatures, enums, file lists, or implementation steps “for reference.” Split mixed documents: keep the non-derivable rationale and move any admitted guard into the mechanism selected below rather than narrating the current implementation. Historical decisions remain immutable; supersede them with a new dated record and an explicit link.

`knowledge-policy.config.ts` is the executable repository policy. The template default checks relative links and validates decision/runbook metadata when those directories are used, while allowing product forks to keep their own API guides, contribution documents, domain manuals, local READMEs, or stricter document classes. Change the configuration deliberately rather than bypassing the guard.

## Regression guards

A guard stops the next agent from repeating a mistake with fresh context. Fixing something does not earn one.

Build a guard when all three hold:

1. The correct path was not obvious: a wrong first instinct, required research, or a plausible-looking alternative that is subtly wrong.
2. The wrong path is still writable. When a type or API already makes it impossible, that is the guard.
3. The correct pattern fits in one sentence. An unnameable rule cannot be enforced or explained.

Every human-authored PR with a conventional `fix` title puts its verdict in plain text at the start of the body, immediately after any `Closes #N` lines. Bot-authored PRs such as Renovate updates are exempt:

```text
Regression guard: added <name>
Regression guard: covered by <name>
Regression guard: not warranted, <one-line reason>
```

Pick the earliest mechanism that fires, not the most thorough one. Start at 1 and move down one level only when the level above cannot express the rule. A guard that fires while the agent writes the line teaches the pattern; one that fires in CI reports a failure after the reasoning is already committed.

1. Make it unexpressible: narrow the type, signature, schema, or API; when two declarations must agree, derive one from the other (a generated route, env or schema type, `satisfies` on a registry, one exported constant); or enable the compiler option that rejects it.
2. Catch it while writing: an ESLint rule or PreToolUse hook, for a mistake with a recognizable source pattern that no type can rule out. State the correct pattern and its reason in the message.
3. Catch it before the push: a static check or build artifact guard.
4. Prove the behavior: a test, when only the outcome separates right from wrong. A comparison of two declarations that a type can relate belongs at 1. Take the cheapest layer that fails for the same causal reason, from pure Vitest, `convex-test`, component, SvelteKit HTTP, artifact, and local Playwright through deployed HTTP and deployed Playwright.
5. Write it down: an `AGENTS.md` line or a skill, for judgement calls with no mechanical signature. Weakest option, because it works only when read first.

A property run (`bun run --filter @repo/web test:properties`) finds defects and guards none. A violation it records is a lead. A deterministic reproduction makes it a confirmed defect, and the fix earns its guard from the list above.

Guard a rendered detail (DOM ancestry, wrapper placement, CSS class, copy, position, size, spacing, order, color, transition-timed styles) only when that exact property is a published user or platform contract. A visible layout fix stays a rendered detail even when a user notices it: inspected screenshots are its evidence, and its verdict is `Regression guard: not warranted, <what the screenshots show>`. Layout that code computes from data or input is behavior and earns a test.

A finished mechanical guard fails on the buggy revision for the same causal reason, and its message names the correct pattern. When it does not, move one boundary outward or rewrite the message. A written guard is finished when one sentence names both the triggering situation and the required pattern in the nearest `AGENTS.md` or applicable skill.

## Core commands

- `bun run --filter @repo/web build` — production build
- `bun run dev` — local Vite + embedded Convex backend
- `bun run --filter @repo/web dev:cloud` — Vite + cloud Convex backend
- `bun scripts/static-checks.ts <changed files...>` — required after implementation
- `bun scripts/static-checks.ts --scope types` — required once before final handoff or PR for changes to JS, TS, Svelte, Convex, email templates, or Autumn config; pre-commit intentionally runs only staged lint and the staged secret scan
- `bun run --filter @repo/web test:unit` — Vitest unit suite
- `bun run --filter @repo/web test:files <files>`: single test files; an unmatched name fails, but passes in `test:unit`
- `bun run test:upstream-report` — repository-backed detector suite; required after upstream-report code or test changes
- `bun run --filter @repo/web test:e2e` — Playwright suite; required after E2E changes
- `bun run --filter @repo/web check:agent`: one conversation of the app's chat agent with a scripted model on a throwaway local backend; required after an update of `@convex-dev/agent`, `ai` or `convex`
- `bun run --filter @repo/web test:properties`: Bombadil property exploration of the local test stack; on demand and advisory
- `bun run test` — complete test suite
- `bun run --filter @repo/backend check:convex` — quick check while writing; required only when Convex code imports a changed `packages/backend/` file and none changed in its `{convex,confect,convex-components}/`

Check whether the development server is already running before starting another one.

## Deployment and environment safety

With the repository variable `DEPLOY_STAGING` set, your merge is finished when live: check staging, [promote](docs/deployment/production.md#promote-a-commit) the newest tested commit containing it, then read `/_app/version.json` on production. Start any post-release watch at the promotion.

Deployment is push-driven. Never run `convex deploy`, `bun infra/deploy.ts` or `alchemy deploy` locally; CI owns deployment credentials and targets.

Two Varlock schemas cover separate runtimes:

| Schema                                | Runtime                    | Generated types                            |
| ------------------------------------- | -------------------------- | ------------------------------------------ |
| `apps/web/.env.schema`                | SvelteKit / Worker / local | `apps/web/src/varlock-env.d.ts`            |
| `packages/backend/.env-convex.schema` | Convex backend             | `packages/backend/confect/convex-env.d.ts` |

Use `.env.local` for SvelteKit and `.env.convex.local` for the local Convex backend. Public browser variables must be declared `@public`; application code imports `PUBLIC_*` variables from `$app/env/public` after listing them in `apps/web/src/env.ts`.

## Plan mode

Keep plans concise. End with unresolved questions only when a user decision is genuinely required.
