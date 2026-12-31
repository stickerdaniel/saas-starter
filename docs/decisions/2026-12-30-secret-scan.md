---
type: decision
date: 2026-12-30
status: historical
---

# Betterleaks scans each commit for credentials, from a hook that needs no packages

## Decision

`scripts/secret-scan.ts` downloads one pinned Betterleaks release, checks its SHA-256 and pipes a patch from Git into it. The pre-commit hook passes the staged changes, the `Secret Scan` workflow passes each new commit and its message. Renovate updates the version and the checksums.

`scripts/secret-scan.toml` adds rules for Convex deploy and admin keys and for Autumn secret keys, because the default rules miss them outside a named variable or miss them completely.

The hook is a committed file in `.husky/_`, and the husky package is gone.

## Why

- `core.hooksPath` is one setting for all worktrees of a clone. Husky creates its folder during `bun install`, and Git skips a hook whose folder is missing without a message. A committed hook exists as soon as the worktree does.
- An older branch still installs husky, which writes `.husky/_` into that setting. With the committed hook at the same path, no install on any branch turns it off.
- Gitleaks accepts security patches only, and [its README](https://github.com/gitleaks/gitleaks#readme) names Betterleaks as the successor by the same author.
- Measured on 2026-12-30 with a credential in the scanned change, Gitleaks 8.30.1 exits 0 with `no leaks found` for a commit range that does not exist and for staged changes under `color.ui=always`. Betterleaks 2.0.3 exits 1 in both cases.
- In the last 300 commits, Gitleaks reports 8 invented values and Betterleaks 5 with the rule `generic-password` off. That rule alone reports 21 more.

## Constraints

- The scanner skips some files by name and prints nothing about them: images including SVG, fonts, lock files such as `bun.lock` and `package-lock.json`, `go.mod` and `go.sum`, `node_modules`, `bower_components`, vendored Go and Ruby packages, Python environments, Gradle and Maven wrapper files, `gitleaks.toml`, and JavaScript files named like Angular, Bootstrap, jQuery, Plotly or Swagger UI. A config with its own `prefilter` did not change that. The rule for a password in a URL also skips test paths.
- The hook reads no commit message. A credential there is found on GitHub, after the push.
- Betterleaks can send a finding to its provider to check whether it works. The script passes no such option and removes `BETTERLEAKS_*` from the environment.
- `git log -p` shows no changes for a merge commit. `--remerge-diff` shows what the merge itself changed, and it needs Git 2.35.
- The [Gitleaks action](https://github.com/gitleaks/gitleaks-action#readme) requires a licence key for organizations. The workflow downloads the public release instead, so private forks and pull requests from forks need no secret.

## Rejected alternatives

- **Gitleaks:** no new rules, and the silent passes above.
- **TruffleHog:** AGPL-3.0, and by default it sends a credential to its provider to check whether it works.
- **Secretlint:** an npm package, so a worktree without packages could not run it.
- **A new hooks folder such as `.githooks`:** an install on an older branch sets `core.hooksPath` back to `.husky/_`, and the hook is off again for every worktree.
