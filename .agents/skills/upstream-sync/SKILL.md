---
name: upstream-sync
description: "Started by a human and by nothing else. Reviews and integrates upstream saas-starter template changes into a fork: detects the fork point of a content copy, shared-history clone, or GitHub fork, lists every upstream commit since the last sync, guides reviewing each one to integrate, skip, or exclude with a reason, adapting to this fork's divergences (branding, theme, env/deploy, i18n, fork-owned features), then ships one consolidated PR. Use when a human asks to sync from upstream or pull template changes, and at no other time. Sending a fix the other way is upstream-report."
argument-hint: '[--type fix|feat|...] [--tag security]'
allowed-tools: Bash, Read, Edit, Grep, Glob
---

# Upstream Template Sync

Pull later template changes into this fork. The goal is to review **every** upstream
enhancement, understand it, and integrate what fits: bug fixes, features, refactors,
chores, and security fixes alike. Security fixes are never optional and apply first,
but this is a comprehensive review, not a security-only pass.

Run the same per-commit review in every creation model: a content copy from the CLI or
GitHub template, a shared-history clone, and a GitHub fork. Only the way the script finds
the fork point differs. In a clone or fork, `git merge upstream/main` moves bytes without
knowing what this fork rebuilt, so port each upstream commit by its intent, one at a
time, including commits a merge has already brought in.

## When to use

Only when a human asks, in those words or close to them: "sync from upstream", "pull
template changes", "what did saas-starter add", "apply the upstream fix".

Never start this yourself. A sync rewrites files across the whole repository against a
range of foreign commits, and deciding to take that on is the human's call, not an
inference from having noticed the template moved. Sending a fix in the other direction
is `upstream-report`, and that one is yours to run.

## When to STOP and ask the human

Before asking which design or behavior an area should take, list the upstream's open PRs
for that area (`gh pr list --repo "$(git remote get-url upstream)" --search <area>`). A newer upstream design
there is the default answer: port it from the PR head and name the PR in the sync PR body.

- A candidate commit touches a file this fork has heavily rewritten (auth, schema, deploy config). Show the diff; do not auto-apply.
- The range reaches the deploy switch (tag `deploy-scripts-final`). Follow [reference/deploy-switch.md](reference/deploy-switch.md).
- Fork-point detection returns a `closest-tree GUESS` or an `UNCONFIRMED` shared-history point. Confirm the commit with the human and record it as `forkPoint` in `.upstream-sync.json` before proceeding.
- A ported commit needs an env var that does not exist as a preview deployment default.
- A commit adds a capability this fork does not have and the case against it is that the
  fork does not want it. No diff answers that, and excluding is permanent. Ask.
- Once, right before the merge. Never auto-merge.

## Create an isolated worktree

Start every sync in a fresh worktree and run every later command from its path.
Discovery reads `.upstream-sync.json` from the checkout it runs in, and the shared
checkout can lag `origin`: its older marker lists commits the last sync already
reviewed. A parallel process can also sweep up staged files there.

```bash
bun run worktree chore/upstream-sync   # branches from freshly fetched origin/<trunk>
```

## Discover the upstream range

```bash
bun run upstream:sync                                              # fork point and the method that found it
bun .agents/skills/upstream-sync/scripts/list-upstream-changes.ts  # every commit since last sync, oldest-first
```

Discovery leaves this fork's files alone, and it is not read-only: the fork-point script
adds or repoints the `upstream` remote and fetches it. Both are shared by every linked
worktree. A concurrent `upstream-report` aborts if this mutation lands before its report finishes.
Re-run the report after discovery finishes.

The header of `scripts/find-fork-point.ts` defines the fork-point resolution order.
The list scopes from `.upstream-sync.json`'s `lastSynced` (falls back to the fork
point on the first sync). A merge leaves `lastSynced` in place, so merged commits stay
on the list until `--mark-synced` records the finished review. Each row shows a
priority tag, the divergence categories it touches, and the file count. Oldest-first is the integration/dependency order.
When the marker's `omitted` names path sets this project left out, such as `tests`, a row whose files all belong to them shows `(omitted-only)`; it stays on the list and still gets a verdict.
When this fork removed a whole area, add its folders to the marker's `omittedPaths` before the review.
`--json` gives machine output; `--type` / `--tag` narrow the view (review-all stays
the default). The upstream defaults to the template this skill shipped from; if this
fork was forked from another fork, pass `--upstream <url>` (or set `upstreamUrl` in the
marker) to point at the right template. Both scripts stop when `origin` has a newer
marker than this checkout; start over from a fresh worktree.

## Map the workspace move

`scripts/apply-layout.ts` maps this fork's paths and imports through the move table
`layout/v3.ts` and the fork's `.upstream-sync.layout.ts`. Before its first mapper command, a fork syncs to the parent of the move commit while flat and runs `bun install` there.
A module that does not resolve ends the command with exit 2, the specifier, the importing
file and that sentence. Exit 1 is a check that ran and failed.

```bash
bun .agents/skills/upstream-sync/scripts/apply-layout.ts --check   # every tracked path lands on one destination
```

Write the extension after a manifest classification: read the root `package.json` `workspaces`
and every tracked `package.json`. Declare each package the fork keeps in `workspaces` as
`{ owner, root, name, reaches, reachedBy }`, with the `name` of its manifest; its rules land
under its `root`. Owner `root` is for checkout-level tooling that runs before any install; record
why. A directory that holds a declared package beside other files gets disjoint rules: one for
the package, one per other file or subdirectory. A rule may also name one file under a directory
that a base rule moves. A test follows a tracked subject that a file rule moves. `--check` names a qualified test that follows into another owner, and fails on a test
that outlives its deleted subject; resolve that in the flat source before the move.

## Detect this fork's divergences

Do not assume; detect from the diff against the fork point. Categories: branding/legal
config, theme/design tokens, env/deploy config, i18n content, fork-owned features. See
[reference/divergence-categories.md](reference/divergence-categories.md). A commit
touching a diverged file needs extra care: re-apply the upstream _intent_ onto the
fork's values. A commit that touches no diverged area is **not** a free pass. It still
gets the full per-commit verdict. Divergence categories change how much adaptation a commit
needs, never whether you review it.

## Review and classify every commit

The priority tag and divergence categories from discovery are **hints only**. Use them for
ordering and for how much adaptation a commit needs. They are never a gate or a
substitute for review. Read **every** commit's actual diff and give it an explicit
verdict; never integrate, skip, or exclude a commit from its label alone, and never
blind-apply an untagged or unlabeled commit. "Security first" is about apply order, not
about which commits to look at. Review all of them.

Process oldest-first (dependency order). Apply security and bug fixes first, then
features/refactors/chores. For each commit, from its diff, decide:

- **Integrate.** Applies to this fork, possibly adapted.
- **Already present.** The fork already has equivalent code. Grep or `git log` the fork, then skip.
- **Exclude.** Conflicts with a deliberate fork divergence, or re-introduces something
  the fork removed. Record `{sha, reason}` in `.upstream-sync.json` so it is not
  re-triaged next sync. This is the one verdict the marker makes permanent, so it carries
  the burden of proof and an unresolved one is **integrate**. Cost is not a reason: a port
  that is large or lands in rewritten files is **Defer**.
- **Defer.** Applies, but belongs in its own PR (a framework migration, a port into
  files this fork rewrote). Ask the human, open an issue naming the SHA, and record
  `{sha, reason: "deferred to #N: <size or rewritten files>"}` in `excluded`.
  `--mark-synced` moves past it, so the issue is its only tracker.

Map **cross-commit dependencies**: a later commit often assumes an earlier one (a
shared helper, a schema column that became required, a new lint/CI guard, a token
rename). Port prerequisites first or together; never batch-apply the whole range.
The review unit is the first-parent commit, a squash or a merge commit; for an oversized
commit, triage within it by file/hunk. See [reference/triage.md](reference/triage.md).

## Apply in dependency order

Cherry-pick or hand-port in order; a merge commit cherry-picks with `-m 1`. `git apply -3`
is all or nothing: one file with unstaged changes or missing from the index blocks them all,
even those it prints "Applied patch cleanly" for.

- **Branding/theme/config**: re-apply the upstream _intent_ on the fork's values; never clobber fork branding or tokens.
- **i18n JSON conflicts**: use a JSON-aware 3-way deep merge, NEVER a line-based resolver (it corrupts nested objects). See [reference/i18n-merge.md](reference/i18n-merge.md), then run the locale-parity test.
- **Git hooks**: move the fork's own hooks to `.husky/_/<name>` and remove husky. Merge its `pre-commit` into the committed one.
- Skip any commit that purely reverts a fork choice (rebrand, font, removed feature).

## Validate against whole-project CI

`scripts/static-checks.ts` is file-scoped and misses project-wide gates. Run the
project-wide lint, type check, unit tests, and a build before the PR. A newly ported
ESLint rule fires on ALL pre-existing fork files. If a ported commit adds a typed env
var, ensure it exists as a preview deployment default (CI's `convex deploy` fails on a
missing required var; a green local build does not cover the deploy step). See
[reference/ci-gotchas.md](reference/ci-gotchas.md).

## Ship one consolidated PR

The worktree branch carries all integrated commits, grouped thematically for
readable history but applied in dependency order. Do NOT stack PRs (deleting a stack
base closes its child; rebasing a stack onto a moving main re-conflicts on i18n).
Persist the marker as the branch's final commit, so it merges with the ported code:
`bun .agents/skills/upstream-sync/scripts/find-fork-point.ts --mark-synced <reviewed upstream HEAD>`
(updates `lastSynced` + `syncedAt`), then add any `excluded` entries you recorded and
commit `.upstream-sync.json`. List excluded SHAs + reasons in the PR body. Open the PR
right away, then review it and follow it through CI. Ask the human once, right before
the merge, and merge only once the **required** checks are green (a non-required check
may stay UNSTABLE).

Before/after media covers only visible changes adapted to a divergence, as production
users see them.

## Large syncs (many commits): fan out per-commit, not per-category

Run the two discovery scripts once, then parallelize the _triage_ one agent per commit
(plus an adversarial recheck of every dismissal). The commit is the atomic unit of
intent and the only granularity where cross-commit dependencies are visible. A single
**lead** owns the one worktree branch and is the only writer (serialized commits);
subagents return patches + verdicts + dependency notes as text, the lead applies them
in dependency order. Keep the invariant: one branch, one writer, one consolidated PR.

## Template-bug linkage (do not strip on rebrand)

Keep the AGENTS.md "Reporting template bugs from a fork" section intact through rebrands; file
template-originated bugs upstream using its issue template. Fixes flow down (this skill);
bug reports flow up.
