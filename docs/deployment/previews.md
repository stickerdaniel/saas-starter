# Preview deployments

The stack supports 2 kinds of preview stages:

|          | Worker preview                               | Docker preview                                                     |
| -------- | -------------------------------------------- | ------------------------------------------------------------------ |
| Stage    | `pr-<number>`                                | `selfhost-pr-<number>`                                             |
| Web app  | a Cloudflare Worker                          | a Swarm service on the [preview host](self-hosted.md#preview-host) |
| Backend  | a Convex preview deployment                  | a Convex container with its own volume                             |
| Address  | `<name>-pr-<number>.<subdomain>.workers.dev` | one of 3 fixed [addresses](self-hosted.md#addresses)               |
| Deployed | on every push, by `deploy.yml`               | on every push, by `docker-preview.yml`                             |
| Removed  | [Preview cleanup](#preview-cleanup)          | [Preview cleanup](#preview-cleanup)                                |

The sections up to [Order of runs](#order-of-runs) describe the Worker preview. [Docker preview](#docker-preview) describes the other one.

Each pull request gets its own stage `pr-<number>`: a Worker `<name>-pr-<number>` and a Convex preview deployment of the same name, both made by the deploy stack described in [Cloudflare Workers](cloudflare.md). [`.github/workflows/deploy.yml`](../../.github/workflows/deploy.yml) deploys the stage on every push to the pull request, then runs the E2E suite and the Lighthouse budget against it, and writes the preview URL into a comment on the pull request.

A failed Lighthouse budget blocks no merge. The production deploy measures the same budget on the live site, and a failed one turns `main` red.

## Who deploys a pull request

| Pull request from | Job            | Environment    | Starts                                                          |
| ----------------- | -------------- | -------------- | --------------------------------------------------------------- |
| this repository   | `Preview`      | `preview`      | on `pull_request`                                               |
| a fork            | `Fork preview` | `fork-preview` | on `pull_request_target`, after a required reviewer approves it |

A fork's code runs only after a maintainer approves the run of its head SHA in the `fork-preview` environment. The approval is the review of that code: the approved run deploys it with the environment's credentials, runs it in CI, and serves it as a preview. In the starter's shared configuration those credentials reach the production account and team. In the isolated configuration they reach the preview account and team only. A new push to the fork starts a new run that waits for a new approval.

Every job that runs pull request code holds `contents: read` and `pull-requests: read` and saves no cache. The statuses and the comment come from the job `Report preview`, which checks out only the base commit and runs no code of the pull request.

The `Production shape` job deploys stage `shape` with the production build of the app into the `preview` environment, checks it and destroys it again. It runs on a pull request that changes the resolved version of `@sveltejs/kit`, `vite`, `@sentry/sveltekit` or a varlock integration, or changes `infra/package.json`, `infra/bun.lock`, `infra/patches/`, `infra/alchemy.run.ts`, `infra/alchemy-cli.ts`, `infra/app.ts`, `infra/sequence.ts`, `infra/web-build.ts` or one of the two deploy workflows, and on a manual dispatch of the workflow. [`infra/shape-trigger.ts`](../../infra/shape-trigger.ts) holds the list. After the probe, [`infra/sequence.ts`](../../infra/sequence.ts) plants a failing `postbuild` and a new Convex function, deploys stage `shape` again and requires that the deploy fails before the Convex push, with the state rows, the served Worker and the backend functions unchanged.

The self-hosted targets have 5 rehearsal jobs on the runner's own engine, against a single-node swarm. [`.github/workflows/selfhost-rehearsal.yml`](../../.github/workflows/selfhost-rehearsal.yml) runs the first 4 on pull requests. `Self-hosted preview` deploys stage `selfhost-suite`: the stack runs the Convex backend, Caddy and the web service, pushes the functions with test values for the Convex variables, and the job then runs the preview E2E suite as one `full` lane and reconciles its own evidence (`e2e-selfhost-*`). `Self-hosted preview verdicts` deploys the same stack as stage `selfhost` on its own runner. `Self-hosted production shape` deploys stage `selfhost-external` with a production build against a backend container, a Caddy container and a registry the job starts itself. `Self-hosted shared previews` deploys the stages `preview-1` and `preview-10` behind the one proxy of a [preview host](self-hosted.md#preview-host), releases the second again and destroys both with the host cleanup, using a Docker configuration without the stage's context. The second release leaves 2 image tags, and the cleanup has to remove both. Before the second cleanup, the job deletes that stage's backend container. Then it deploys the second stage on the address of the first one and requires an empty database. It requires that each host reaches its own stage, that a release and a destroy leave the other stage and the proxy alone, and that the seeded admin gets a live update after sign-in. The 4 jobs run on every pull request that changes `infra/`, `docker/`, `.github/actions/deploy-stage/`, `.github/workflows/selfhost-rehearsal.yml`, `apps/web/vite.config.ts`, `apps/web/scripts/`, a path of the `Production shape` list, or the resolved version of one of its packages or `@sveltejs/adapter-node`, forks included. They hold no secret, name no environment and keep the stack state on the runner, encrypted with a passphrase of the run. `Self-hosted web` in `deploy.yml` deploys stage `selfhost-web` against a Convex preview deployment with the `preview` environment's credentials, on dispatch only. After the probe of a stage named `selfhost`, `selfhost-external` or `selfhost-web`, [`infra/selfhost.ts`](../../infra/selfhost.ts) deploys a failing image build, a second release, a release whose server fails at start, a release whose migration fails after the push and, on stage `selfhost`, a release without the password of the seeded admin, and requires a start-first update without a failed request, a rollback of the failing release, a kept backend with its data and key, the memory and swap limits of both containers, the production gates on the stack's variables, and no secret in the Docker arguments, the logs, the image history or the state. After the destroy it requires that nothing of the stage is left and that an unrelated container still runs.

## Order of runs

All writers of one stage share the concurrency group `deploy-pr-<number>` with `queue: max`: the deploys of both admission jobs and the cleanup. A push during a running E2E suite waits for it, and no run cancels another. Before it changes anything, the deploy entry checks that the pull request is still open and that its head is the commit the run checked out; a run of an older push deploys nothing.

Previews keep their Convex data across pushes of one pull request. The seeded admin keeps its first password.

## Docker preview

[`docker-preview.yml`](../../.github/workflows/docker-preview.yml) deploys a pull request to the [preview host](self-hosted.md#preview-host). It runs once the repository variable `DEPLOY_PREVIEW_ORIGIN` is set.

| Pull request                                   | Result                                                                     |
| ---------------------------------------------- | -------------------------------------------------------------------------- |
| from this repository, opened by a person       | gets a stage and an address                                                |
| from this repository, opened by a bot          | no deploy                                                                  |
| from a fork                                    | no deploy                                                                  |
| from a branch that is older than this workflow | no deploy, the run ends green and the log asks for an update of the branch |
| on a host whose addresses are all taken        | no deploy, the run ends green, and the log and the comment say so          |
| with a merge conflict                          | no run, the preview and the comment stay at the last commit without one    |

GitHub runs the workflow of the merge commit, but the deploy runs the code of the branch. An older branch does not know the addresses and would deploy past the limit of the host. The job `Check the branch` therefore looks for the workflow file on the branch itself. It runs before the deploy job and holds no secret.

The deploy job runs the pull request's code with root access to the host. [Preview host](self-hosted.md#preview-host) describes what follows from that. The job signs in as the seeded admin and waits for a live update after each deploy.

A comment on the pull request names the address. Open the preview in a private window. The browser can still hold drafts and cookies of the pull request that had the address before. When all addresses are taken, the comment says that instead, and the next push tries again.

The address belongs to the pull request until it closes or has no deploy for `PRODUCT.preview.expireAfterDays` days. After that it can show another pull request.

All deploys and cleanups of the host wait in the concurrency group `deploy-preview-host`. One runs at a time, across all pull requests.

## Branch protection

Protect the production branch, require the `required` check, and leave **Require branches to be up to date before merging** disabled so independent PRs can finish their checks in parallel. `.github/workflows/required-checks.yml` posts `required` as a commit status on each pull request head: it fails when any workflow run, check run or commit status there fails, is cancelled or times out, and passes once every one has finished, including the preview's `E2E Tests` and `Lighthouse` statuses from the report job. A cancelled run counts as unfinished for one minute, because GitHub lists the run that replaces it a few seconds late. The `Lighthouse` status passes in every case, its description names the result. `required` ignores `docker-preview.yml`, so a red Docker preview stops no merge. A job skipped by its condition and a workflow its path filter never started count as passed. A project created without tests has no such workflow and requires `Lint & Format`, `Knip`, `Secret Scan` and `English PR Metadata` instead; its deploy workflow skips the E2E and Lighthouse jobs. `English PR Metadata` checks the pull request title and each prose paragraph in the body. `Lint & Format` runs the Convex consumer-compatibility guard against the candidate it checks. Before merging, fetch the target and inspect intervening changes; update for conflicts or actual integration dependencies. Checks on an older candidate do not certify the combined tree after the target advances.

The guard forces the compatibility release for a renamed function. Alias retirement still needs operational evidence: browser bundles can remain open indefinitely, and a scheduled target must remain until every pending `runAfter` or `runAt` job carrying its old path has run or been cancelled.

## Seeded admin

`after-push.ts` seeds an admin user (`admin@preview.dev`) on every preview. Set the password once as a Convex preview default env var; every new preview deployment inherits it:

```sh
bunx convex env default set --type preview PREVIEW_ADMIN_PASSWORD '<password>'
```

On Convex Cloud a failed seed is a warning, so a project without the password still gets its preview.

On a self-hosted backend a failed seed fails the deploy before the web service changes. The stack passes `PREVIEW_ADMIN_PASSWORD` from the environment of the deploy to the backend, so set it there.

## Preview cleanup

[`.github/workflows/preview-cleanup.yml`](../../.github/workflows/preview-cleanup.yml) destroys the stage of a closed pull request with the `preview` environment's credentials. It checks out the default branch, waits for the stage's concurrency group, reads the pull request again and runs `alchemy destroy` only when the pull request is closed. An open pull request or a GitHub API error deletes nothing. After the destroy it checks that the Worker answers 404, that Convex lists no deployment of the stage and that the state store holds no record of it, and fails otherwise.

It starts in three ways:

- on `pull_request_target: closed`, for that pull request,
- every day at 04:41 UTC, for every `pr-*` stage the state store records, one job per stage,
- on a manual dispatch with `retire-all`, which destroys every recorded `pr-*` stage, the ones of open pull requests included.

The job `Clean the preview host` does the same for `selfhost-pr-*` stages. It reaches the host through its [tunnel](self-hosted.md#connection-of-the-jobs) with credentials from the `preview-host` environment and holds no Cloudflare credential. It runs on the same 3 triggers once the repository variable `DEPLOY_PREVIEW_ORIGIN` is set. All its runs wait in one concurrency group, `deploy-preview-host`. The daily run covers every stage that the engine lists. When it fails, it opens one issue and adds none while that issue is open. It also destroys stages that reach the [age limit](self-hosted.md#limits), even for open pull requests. The dispatch input `retire-host` includes stages of open pull requests. The dispatch input `expire-after-days` replaces the age limit for that run. The `retire-all` input does not apply to this job. [Cleanup and recovery](self-hosted.md#cleanup-and-recovery) describes its checks.

Convex also expires preview deployments after 5 days (14 on Professional), and the team quota is 40 counted across all projects. The cleanup keeps the count down.
