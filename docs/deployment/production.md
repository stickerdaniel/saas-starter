# Production deployment

Set the `production` GitHub environment and the Convex production variables listed in the [environment variable matrix](../reference/environment.md).

- GitHub: repository Settings > Environments > `production` (secrets and variables)
- Convex: Select your Prod deployment > Settings > Environment Variables > Add

The deploy stack writes `SITE_URL` and `CAPABILITY_PROFILE` on the production deployment itself. To run production on your own Node server instead, see [Self-hosted production](self-hosted.md). For your own domain, see [Custom domains](custom-domains.md).

## Deploy

Merge a reviewed pull request into `main` and the `Production` job of [`.github/workflows/deploy.yml`](../../.github/workflows/deploy.yml) deploys the resulting push as stage `prod`. Deployment is push-driven, so whatever the merge puts on that branch becomes the production build. Only a `push` to `refs/heads/main` starts that job, and only that job names the `production` environment. Keeping review in that path is a maintainer procedure; what branch protection enforces is the narrower technical half described under [Preview deployments](previews.md), that a pull request's required checks passed on its tested candidate. Inspect intervening changes before merging an independent PR whose target has advanced. Verify or configure those settings separately for each fork, since they live in GitHub rather than in this repository and an organization rule may already supply some of them.

Production deploys queue in the concurrency group `deploy-prod`; a newer push waits for the running deploy and cancels none. The job checks after the deploy that the served `/_app/version.json` names the merged commit and that the served Worker version is the one the stack uploaded.

The production Worker and the Convex production deployment carry a retain policy: no destroy of stage `prod` deletes them. Never run `alchemy destroy --stage prod`.

## First Admin

Sign up on the site, then either set the user's role to `admin` in the Convex dashboard or run (with the email you signed up with):

```bash
bunx convex run admin/mutations:seedFirstAdmin '{"email":"you@example.com"}' --prod
```

## Resend webhook (optional)

For email event tracking (delivery, bounce, open, click):

1. Resend dashboard > Webhooks > Add Endpoint
2. URL: `https://<your-deployment>.convex.site/resend-webhook`
3. Select events: `email.delivered`, `email.bounced`, `email.complained`, `email.opened`, `email.clicked`
4. Copy the signing secret and set it on Convex: `bunx convex env set RESEND_WEBHOOK_SECRET <secret> --prod`
