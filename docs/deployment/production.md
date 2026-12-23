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

Merge a reviewed pull request into `main` and the `Production` job of [`.github/workflows/deploy.yml`](../../.github/workflows/deploy.yml) deploys the resulting push as stage `prod`. Deployment is push-driven, so whatever the merge puts on that branch becomes the production build. Only a `push` to `refs/heads/main` starts that job, and only that job names the `production` environment. Keeping review in that path is a maintainer procedure; what branch protection enforces is the narrower technical half described under [Preview deployments](previews.md), that a pull request's required checks passed on its tested candidate. Inspect intervening changes before merging an independent PR whose target has advanced. Verify or configure those settings separately for each fork, since they live in GitHub rather than in this repository and an organization rule may already supply some of them.

Production deploys queue in the concurrency group `deploy-prod`; a newer push waits for the running deploy and cancels none. A production run deploys only the tip of `main`: a run whose commit is no longer the tip logs the newer commit and deploys nothing. A rerun of an older run does the same when that run's `deploy.yml` passes `tip-ref`. The job probes the served release after the deploy, with the checks of the table above.

The resources of the row `Kept by a destroy` carry a retain policy: no destroy of stage `prod` deletes them. A destroy removes the Docker web service, and the next deploy creates it again. Never run `alchemy destroy --stage prod`.

On Convex Cloud, changing `CONVEX_PROJECT_ID` requires a token that can read the stored production deployment. The next deploy moves it into the new project. Data and URL stay. The deploy fails if that deployment is unreadable. It never uses the new project's existing production deployment.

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
