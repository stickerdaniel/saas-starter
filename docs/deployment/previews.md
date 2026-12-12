# Preview deployments

Each PR gets its own preview deployment with an isolated Convex preview backend. Supports both Cloudflare Workers and Vercel. Pull requests from forks get a Cloudflare preview only after a maintainer approves the `fork-preview` environment in the [fork preview workflow](../../.github/workflows/e2e-fork-preview.yml).

Create a Convex project at [dashboard.convex.dev](https://dashboard.convex.dev) and connect your repo to your hosting platform: [Cloudflare Workers](cloudflare.md) or [Vercel](vercel.md).

Protect the production branch, require the `required` check, and leave **Require branches to be up to date before merging** disabled so independent PRs can finish their checks in parallel. `.github/workflows/required-checks.yml` posts `required` as a commit status on each pull request head: it fails when any workflow run, check run or commit status there fails, is cancelled or times out, and passes once every one has finished, including the preview's late `E2E Tests` and `Lighthouse` statuses. A job skipped by its condition and a workflow its path filter never started count as passed. A project created without tests has no such workflow and requires `Lint & Format`, `Knip` and `English PR Metadata` instead. `English PR Metadata` checks the pull request title and each prose paragraph in the body. `Lint & Format` runs the Convex consumer-compatibility guard against the candidate it checks. Before merging, fetch the target and inspect intervening changes; update for conflicts or actual integration dependencies. Checks on an older candidate do not certify the combined tree after the target advances. Hosting builds start from a push, so the push-time check can report a problem after a build has already started.

The guard forces the compatibility release for a renamed function. Alias retirement still needs operational evidence: browser bundles can remain open indefinitely, and a scheduled target must remain until every pending `runAfter` or `runAt` job carrying its old path has run or been cancelled.

The deploy script (`apps/web/scripts/deploy.ts`) auto-detects the platform from environment variables (`WORKERS_CI`, `CF_PAGES`, or `VERCEL`), tags and pulls translations, runs `bun x convex deploy` to create a preview backend named after the branch, auto-computes `PUBLIC_CONVEX_URL` and `PUBLIC_CONVEX_SITE_URL` from the deploy output, and sets `SITE_URL` on the Convex instance to match the preview URL. It also seeds an admin user (`admin@preview.dev`) on every preview. Set the password once as a Convex preview default env var, every new preview deployment inherits it regardless of which CI builds it:

```sh
bunx convex env default set --type preview PREVIEW_ADMIN_PASSWORD '<password>'
```

## Builds of one branch

A branch has one Convex preview. A generation is a commit plus the build's site URL. The preview's `PREVIEW_GENERATION` environment variable names the generation that may use it. Builds of one generation share the preview. A build of another generation replaces it.

Each preview build of a branch runs `apps/web/scripts/deploy/steps.ts`:

1. It looks up the branch preview, reads its marker, and reads `lastDeployTime` of an unmarked preview with the preview deploy key.
2. It reads the branch head on origin (`git ls-remote`). Another commit at the head stops the build as `superseded`.
3. It deletes the preview by its observed name when the marker names another commit, when the marker names this commit with another site URL in the build's first attempt, or when the preview is unmarked and a push reached it.
4. It runs `convex deploy --preview-name <branch>`, which returns the branch preview or creates one and deletes nothing. The `--cmd` guard (`apps/web/scripts/deploy/preview-guard.ts`) runs before the push. It refuses a preview of another generation, writes this generation's marker on an unmarked preview after a head read, reads the head again, and confirms the marker.
5. A guard refusal, a deleted target or a push collision starts the next attempt. A build runs at most 4 `convex deploy` executions. An execution that ended by a signal ends the build.
6. After the frontend build, the build reads the marker again and fails as `superseded` unless the preview still carries its generation. A Workers build reads the head once more before `wrangler versions upload`.

The protocol needs no secret beyond `CONVEX_PREVIEW_DEPLOY_KEY`. The key must have the form `preview:<team>:<project>|<key>`. A preview build of a branch fails before its first Convex call otherwise.

A rebuild of one generation reuses the live preview: its data stays, the seeded admin keeps its first password, and its expiry stays at 5 days after the first build (14 days on Professional, Business and Enterprise). A new commit gets an empty database and a new expiry.

A head read that fails 3 times, a missing ref and a build without a commit SHA give an unknown head, which passes. Builds are then not ordered by commit, as before.

The platforms do not support the following cases, and the protocol accepts them:

- Publication is not fenced. Cloudflare gives the preview alias to the last upload, and Vercel and Pages publish after the build command returns. A build whose preview a build of another generation replaces after the final check publishes a frontend whose backend is deleted.
- A build of a new commit deletes the old preview before its own frontend is live. The old frontend has no backend during that time, and keeps none if the new build fails.
- Vercel and Pages give each build its own URL, so two builds of one commit have different generations and replace each other's preview in the order in which they observe it. The final `SITE_URL` can belong to the build that lost and failed, even when exactly one build succeeds.
- An older build whose marker write the backend stores late leaves a foreign marker on the newer build's preview. The older build never pushes. A refusal or a push collision of the newer build starts another attempt; a marker mismatch in the final check ends the build.
- Push collisions between builds of one generation can use up the 4 executions.
- A force push that returns the branch to an earlier commit lets a late delete or marker write of the commit in between hit the restored commit's preview.
- During rollout or rollback, a build with the earlier script replaces a preview with `--preview-create`.
- Platform expiry, pull request close, the quota prune of another build and manual changes delete previews outside the protocol.

On Workers Builds, a failed build of the head SHA does not select the branch's E2E concurrency group. While its own group key differs from the branch name, it cannot cancel the run of a successful build. It still writes failure statuses for `E2E Tests` and `Lighthouse`.

## Preview cleanup

Convex expires preview deployments after 5 days (14 on Professional), and the team quota is 40 counted across all projects. An active repo reaches that ceiling well before the TTL frees anything, and once it does, creating a preview fails with `DeploymentQuotaReached`.

Two optional mechanisms keep the count down:

- **On PR close** (`.github/workflows/delete-convex-preview.yml`) deletes the branch's preview as soon as its PR is merged or closed, so a short-lived PR stops holding a slot for days. It resolves the deployment by the branch's canonical identifier, treats an already-deleted preview as success, and fails closed without deleting anything if two identifiers normalize to the same slug.
- **On quota exhaustion** (`apps/web/scripts/deploy/steps.ts`) prunes the oldest eligible preview and retries once when a build hits `DeploymentQuotaReached`. It never prunes the current branch, the newest preview, or a branch that still exists on the remote.

Both read `CONVEX_MANAGEMENT_TOKEN` and `CONVEX_PROJECT_ID`, and they run in different environments, so the values have to be set in two places: GitHub Actions for the workflow, and the hosting platform's build settings for the deploy script (see the [env matrix](../reference/environment.md)). Configuring one leaves the other silently inactive, which is easy to miss because the deploy script only reports its half when a build is already failing.

The token is team-scoped. Mint it on the team that owns this project: a token from another team you belong to is valid and authenticates fine, yet every call for this project returns `404` rather than an authorization error.
