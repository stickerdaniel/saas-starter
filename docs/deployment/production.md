# Production deployment

Stage `prod` runs on the targets `hosting.production` names in [`infra/product.ts`](../../infra/product.ts). Both targets deploy through the same job and the same release gates:

|                             | Cloudflare Worker and Convex Cloud                                                          | Docker service and self-hosted Convex                                                                    |
| --------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| GitHub settings             | `production` environment, [zone inputs](cloudflare.md#zone-inputs)                          | `production` environment, [variables](self-hosted.md#variables)                                          |
| Convex production variables | Convex dashboard: select your Prod deployment > Settings > Environment Variables > Add      | `bunx convex env set` in `apps/web`, no `--prod` ([Backend variables](self-hosted.md#backend-variables)) |
| First deploy                | 1 run                                                                                       | 2 runs on a new managed backend ([First deploy](self-hosted.md#first-deploy))                            |
| Served release check        | `/_app/version.json` names the merged commit, the served Worker version is the uploaded one | `/_app/version.json` names the merged commit, the service runs the built image with a healthy task       |
| Kept by a destroy           | the Worker and the Convex production deployment                                             | the network, Caddy with its certificate volume, the backend volume                                       |
| Rollback                    | a revert commit on `main` ([Rollback](cloudflare.md#rollback))                              | a revert commit on `main` ([Rollback](self-hosted.md#rollback))                                          |

Set the Convex production variables listed in the [environment variable matrix](../reference/environment.md). The deploy stack writes `SITE_URL` and `CAPABILITY_PROFILE` on the production backend itself. For your own domain, see [Custom domains](custom-domains.md).

## Deploy

Merge a reviewed pull request into `main` and the `Production` job of [`.github/workflows/deploy.yml`](../../.github/workflows/deploy.yml) deploys the resulting push as stage `prod`. Deployment is push-driven, so whatever the merge puts on that branch becomes the production build. Only a `push` to `refs/heads/main` starts that job. The other way into the `production` environment is the workflow `Promote`, which works only with [staging](#staging-and-promotion) turned on. Keeping review in that path is a maintainer procedure; what branch protection enforces is the narrower technical half described under [Preview deployments](previews.md), that a pull request's required checks passed on its tested candidate. Inspect intervening changes before merging an independent PR whose target has advanced. Verify or configure those settings separately for each fork, since they live in GitHub rather than in this repository and an organization rule may already supply some of them.

Production deploys queue in the concurrency group `deploy-prod`; a newer push waits for the running deploy and cancels none. A production run deploys only the tip of `main`: a run whose commit is no longer the tip logs the newer commit and deploys nothing. A rerun of an older run does the same when that run's `deploy.yml` passes `tip-ref`. The job probes the served release after the deploy, with the checks of the table above.

The resources of the row `Kept by a destroy` carry a retain policy: no destroy of stage `prod` deletes them. A destroy removes the Docker web service, and the next deploy creates it again. Never run `alchemy destroy --stage prod`.

On Convex Cloud, changing `CONVEX_PROJECT_ID` requires a token that can read the stored production deployment. The next deploy moves it into the new project. Data and URL stay. The deploy fails if that deployment is unreadable. It never uses the new project's existing production deployment.

## Staging and promotion

By default a merge to `main` goes live. The repository variable `DEPLOY_STAGING` changes that: a merge then deploys stage `staging`, and the workflow [`Promote`](../../.github/workflows/promote.yml), started by hand, puts one tested commit live. The value names the GitHub environment whose keys staging uses.

Staging is a stage of its own with a production build, its own web app and its own backend. On Convex Cloud, that is a deployment of type `prod` with the reference `staging` in the project of the named environment. It starts empty, sends real mail and runs the crons, so give it test accounts and a sandbox billing key.

### Turn it on

1. Choose the environment. With the Worker target, `preview` works. A self-hosted production needs an environment `staging` of its own ([Staging on a Docker host](self-hosted.md#staging-on-a-docker-host)). `production` is refused.
2. Keep `SITE_URL` out of the repository variables. Staging would otherwise report the address of production. Without the variable, the Worker answers on `https://<name>-staging.<WORKERS_SUBDOMAIN>.workers.dev`. Keep the PostHog and Sentry values out of them too, and out of the named environment unless they name projects of staging: its build takes the values it finds, and its events would land in the project of production.
3. Enable issues in the repository, because [`Release Status`](#waiting-changes) reports waiting commits there. Then set the variable to the environment of step 1, for example `gh variable set DEPLOY_STAGING --body preview`.
4. Merge a change. The first deploy creates the backend and stops with `Missing required Convex environment variables: ...`. Set the listed variables on the deployment `staging`, without `AUTH_E2E_TEST_SECRET` and `PREVIEW_ADMIN_PASSWORD`, then rerun the job.
5. Create the first admin as in [First Admin](#first-admin), on Convex Cloud with `--deployment staging` in place of `--prod`. When the environment names another Convex project than your checkout, write `--deployment <project-slug>:staging`.

### Promote a commit

Open Actions > Promote > Run workflow on `main`, or run `gh workflow run promote.yml -f commit=<sha>`. An empty field takes the commit on staging. The run refuses a commit unless all of this holds:

- It is on `main`.
- It contains everything that is live. The live commit itself is allowed, because a changed variable needs a new build.
- It ran on staging, and every workflow of its push to `main` passed. For an [urgent fix](#urgent-fix), the green checks of its pull request count instead.
- No Convex function that the live web app calls is missing from it.

A newer push to `main` cancels the tests of the commit before it. Such a commit is refused, and the message names the newest tested commit that contains it. The summary of the run lists the pull requests that go live and new migration files. GitHub shows the commits of `staging` and `production` under Deployments. The first promotion creates the state store of Alchemy when the Cloudflare account of production has none.

A change in two steps, such as an optional field that becomes required, needs two promotions. Merge the second step after the first one is live. When both steps already wait and the first one never ran on staging, the function comparison refuses every later commit. Put the removed function back in a new commit, promote it, then remove the function again.

A promotion that stops after the Convex push leaves new functions beside the old web app. Promote the same commit again or a newer one. An older one is refused.

"Re-run failed jobs" keeps the function comparison of the first attempt. When another commit went live in between, the deploy stops and asks for a new run.

A promotion whose deploy or probe failed can be live without a record under Deployments. `/_app/version.json` on production names the commit that is served. Promote the commit of that promotion again, or a newer one.

After an update of Alchemy on `main`, a commit without that update can stop in the deploy with `newer than this Alchemy's`. The live site stays as it is. Promote a commit that contains the update. When previews and production share one Cloudflare account, the preview of the update can already cause this stop. Merge the update first, then promote.

### Waiting changes

The workflow [`Release Status`](../../.github/workflows/release-status.yml) runs every 6 hours and after each promotion. It compares `main` with the last record of `production` under Deployments, so a promotion whose probe failed still counts as waiting. When a commit waits longer than 24 hours, it opens the issue `Merged changes wait for production`, which lists the waiting commits with their pull requests and links `Promote`. The issue goes to the person who merged the oldest of them. A later run updates the list, and closes the issue once no commit waits longer than the limit. For another limit, run `gh workflow run release-status.yml -f hours=<number>`.

Before the first promotion, the list starts at the first recorded staging deploy, so commits that landed before it are missing. While neither staging nor production has a recorded deploy, the workflow reports nothing.

### Urgent fix

When everything on `main` may go live, merge the fix and promote its commit. When something on `main` is unfinished:

1. Push a temporary branch at the live commit, which `/_app/version.json` on production names. After a promotion that stopped behind the Convex push, start at the commit of that promotion.
2. Open the pull request of the fix against that branch. All checks run on the live version plus the fix. When `main` has a newer `alchemy` in `infra/package.json`, take that update into the fix branch.
3. Wait until the status `required` is green on the fix commit. Then change the base of the pull request to `main`. On a conflict, merge `main` into the fix branch and solve it there.
4. Merge with "Create a merge commit". A squash puts another commit on `main`, and the button refuses the fix.
5. Promote the fix commit. The head of the pull request is refused once it contains a merge of `main`.
6. Delete the temporary branch.

This way skips staging, because the checks of the pull request count. A project created without the test suite has no such checks, so it takes the first way.

### Turn it off

Check which merged commits still wait, because the next merge puts all of them live. Then delete the variable: `gh variable delete DEPLOY_STAGING`. Close an open issue `Merged changes wait for production` by hand, because `Release Status` stops too. After turning staging on again, promote once: until then, that issue also lists the commits that went live by themselves. The staging stage keeps running with its data and its crons until you remove its web app and its backend by hand.

## First Admin

Sign up on the site, then either set the user's role to `admin` in the Convex dashboard or run in `apps/web` (with the email you signed up with):

```bash
bunx convex run admin/mutations:seedFirstAdmin '{"email":"you@example.com"}' --prod
```

On a self-hosted backend, set the variables of [Backend variables](self-hosted.md#backend-variables) and run the command without `--prod`.

## Resend webhook (optional)

For email event tracking (delivery, bounce, open, click):

1. Resend dashboard > Webhooks > Add Endpoint
2. URL: `https://<your-deployment>.convex.site/resend-webhook`, or on a self-hosted backend `<CONVEX_SELF_HOSTED_SITE_URL>/resend-webhook`
3. Select events: `email.delivered`, `email.bounced`, `email.complained`, `email.opened`, `email.clicked`
4. Copy the signing secret and set it on Convex, in `apps/web`: `bunx convex env set RESEND_WEBHOOK_SECRET <secret> --prod`, on a self-hosted backend without `--prod`
