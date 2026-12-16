# The deploy switch: Workers Builds to the Alchemy stack

The tag `deploy-scripts-final` names the last upstream commit of the old deploy path (`apps/web/scripts/deploy.ts`, Workers Builds, Vercel). The next upstream commit, the switch, replaces that path with the stack in `infra/` and `.github/workflows/deploy.yml`.

Take the switch in two syncs:

1. Sync to `deploy-scripts-final` and deploy it through the fork's current path.
2. Take the switch commit with one of the two procedures below: adoption or opt-out.

A fork never takes the switch and its own deploy changes in one sync. STOP and show the human this page before either procedure: both change GitHub settings and hosting outside the repository.

## Adoption

Adoption moves the fork onto the stack. The fork's existing production Worker and Convex production deployment are adopted, not recreated.

### Choose a configuration

| Configuration          | `production`                           | `preview`, `fork-preview`                                                         | An approved fork run reaches                    |
| ---------------------- | -------------------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------- |
| shared (the starter's) | the Cloudflare account and Convex team | the same account and team                                                         | the whole account and team, production included |
| isolated               | the Cloudflare account and Convex team | a second Cloudflare account and a Convex team that holds only the preview project | the preview account and team only               |

In the shared configuration, stage names and state namespaces keep the stages apart; they are no security boundary. An approval in `fork-preview` is trust in the approved code with the whole account and team. In the isolated configuration, an approval is trust in that code with the preview zone's test credentials. Choose isolated when the fork accepts pull requests from people it does not trust with production.

### Steps, shared configuration

Run each command from the repository root unless a directory is named.

1. Merge the switch commit into a branch, not `main`.
2. Install both dependency trees: `bun install --frozen-lockfile`, then `bun install --frozen-lockfile --cwd infra`.
3. Set the product identity:
   - `PRODUCT.name` in `infra/product.ts`: the name of the fork's production Worker, the `name` of `apps/web/wrangler.toml` at the tag. The stack adopts the Worker of that name.
   - `CONVEX_PROJECT_ID`: the numeric id of the Convex project that holds the production deployment.
   - `WORKERS_SUBDOMAIN`: the account's `workers.dev` subdomain, the `WORKERS_SUBDOMAIN` build variable of Workers Builds.
4. Create the GitHub environments `production` (deployment branch `main` only), `preview`, and `fork-preview` (required reviewers). Put the zone inputs into each of them, with the same values in all three:
   - secrets `CLOUDFLARE_API_TOKEN` (limited to the account), `CLOUDFLARE_ACCOUNT_ID`, `CONVEX_ACCESS_TOKEN` (a team access token of the team that owns the project)
   - variables `CONVEX_PROJECT_ID`, `WORKERS_SUBDOMAIN`
5. Set `WORKERS_SUBDOMAIN` as a repository variable too. The report job runs without an environment and builds the preview URL from it.
6. The state store: the first deploy bootstraps `Cloudflare.state()` on the account, a Worker `alchemy-state-store` and its Secrets Store secrets. One store holds every stage.
7. Map the origin: the `SITE_URL` build variable of Workers Builds becomes the variable `SITE_URL` of `production`. Previews use their `workers.dev` URL.
8. Move the old builder's variables into the `production` environment, each under the same name: `TOLGEE_API_KEY`, `SENTRY_AUTH_TOKEN`, `CF_PURGE_TOKEN` as secrets; `PUBLIC_SENTRY_DSN`, `SENTRY_ORG`, `SENTRY_PROJECT`, `PUBLIC_POSTHOG_API_KEY`, `PUBLIC_POSTHOG_HOST`, `PUBLIC_POSTHOG_ALLOWED_HOSTS`, `PUBLIC_SNAPDOM_PROXY_URL`, `CF_ZONE_ID` as variables. Move `AUTH_E2E_TEST_SECRET` from the repository secrets into `preview` and `fork-preview`. `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` stay repository secrets: the public E2E lanes run without an environment. `CONVEX_DEPLOY_KEY`, `CONVEX_PREVIEW_DEPLOY_KEY`, `CONVEX_MANAGEMENT_TOKEN`, `WORKERS_NAME` and `PRODUCTION_BRANCH` have no reader after the switch.
9. Check the project's preview default variables in the Convex dashboard: `BETTER_AUTH_SECRET`, `RESEND_API_KEY`, `AUTH_EMAIL`, `EMAIL_ASSET_URL`, `AUTUMN_SECRET_KEY`, `OPENROUTER_API_KEY`, `PREVIEW_ADMIN_PASSWORD`, and `AUTH_E2E_TEST_SECRET` with the environment's value.
10. Open the pull request. Its `Preview` run deploys `pr-<number>` and runs E2E while the old builder still builds it too. A green run is the proof on the new path.
11. Freeze merges into `main`. Wait until no Workers Builds or Vercel build of `main` is active.
12. Disable the old builder: disconnect Workers Builds from the Worker (Settings > Builds) and the Vercel Git integration.
13. Required checks: `required` stays the required check. A fork that requires `E2E Tests` or `Lighthouse` directly keeps those names: the `Report preview` job posts both.
14. Set the variable `DEPLOY_ADOPT=1` in `production`, then merge. The push to `main` deploys `prod` with `--adopt`.
15. Verify: `/_app/version.json` on the production origin names the merge commit, `/.well-known/e2e-config.json` names the Worker version the job printed, and the Convex production deployment keeps its name.
16. Delete `DEPLOY_ADOPT` and end the freeze.

An abort before step 14 restores the builder of step 12. Between step 12 and step 14, `main` has no deploy; merge nothing in that interval.

### Steps, isolated configuration

Follow the shared steps with these differences:

- Step 3: `CONVEX_PROJECT_ID` of `preview` and `fork-preview` names the preview project in the preview team; `WORKERS_SUBDOMAIN` of those two names the preview account's subdomain.
- Step 4: `preview` and `fork-preview` hold the preview account's token and id and the preview team's access token. `production` holds the production account and team.
- Step 5: the repository variable `WORKERS_SUBDOMAIN` holds the preview account's subdomain. The `production` environment's value overrides it for the production job.
- Step 6: each account bootstraps its own state store on its first deploy. The preview store holds every `pr-*`, `shadow` and `shape` stage; the production store holds `prod`.
- Step 8: the Sentry values of `shape` come from `preview`; set them to a test project or leave them empty.
- Step 9: set the preview defaults on the preview project, with test credentials only.

## Opt-out

Opt-out keeps the fork's own deploy. The fork takes the rest of the switch commit and owns the old path from then on; upstream changes to it stop.

1. Merge the switch commit into a branch.
2. Restore the old path from the tag:

   ```bash
   git checkout deploy-scripts-final -- \
     apps/web/scripts/deploy.ts apps/web/scripts/deploy \
     apps/web/scripts/cf-deploy.ts apps/web/scripts/cf-prod-deploy.ts \
     apps/web/scripts/release/branch-head.ts apps/web/src/lib/server/build-document.ts \
     apps/web/wrangler.toml apps/web/vercel.json \
     .github/workflows/e2e-preview-cf.yml .github/workflows/supersede-preview-e2e.yml \
     .github/workflows/delete-convex-preview.yml .github/workflows/e2e-fork-preview.yml \
     .github/workflows/e2e-preview-vercel.yml
   ```

3. Take these files from the tag too, because the restored path reads what the switch removed from them: `apps/web/scripts/build-target.ts`, `apps/web/vite.config.ts`, `apps/web/scripts/build.ts`, `apps/web/scripts/app-version.ts`, `apps/web/scripts/sentry-options.ts`, `apps/web/scripts/sync-locales.ts`, `apps/web/scripts/e2e-ci.ts`, `apps/web/scripts/e2e-ci.fixtures.ts`, `apps/web/e2e/utils/preview-bypass.ts`, `apps/web/e2e/global-setup.ts`, `apps/web/src/lib/server/build-identity.ts`, `apps/web/src/lib/server/auth-proxy.ts`, `apps/web/e2e/utils/request-evidence.ts`, `apps/web/scripts/release/deploy-env.ts`, `apps/web/scripts/release/__fixtures__/execution.ts`, `apps/web/.env.schema`, `apps/web/src/varlock-env.d.ts`, `.github/actions/e2e-run/action.yml`, `scripts/required-checks.ts`, `.github/workflows/required-checks.yml`, and their tests.
4. Restore the dependencies of `apps/web/package.json` at the tag: `wrangler`, `@sveltejs/adapter-cloudflare` with its Renovate hold below 8.0.3, `@sveltejs/adapter-auto` and `@sveltejs/adapter-vercel`. Run `bun install`.
5. Delete `.github/workflows/deploy.yml`, `.github/workflows/deploy-stage.yml` and `.github/workflows/preview-cleanup.yml`, or keep them disabled.
6. Keep `PRODUCT.name` in `infra/product.ts` and `name` in `apps/web/wrangler.toml` the same; `bun run setup` renames only the first.
7. Run the whole-project checks of [ci-gotchas.md](ci-gotchas.md) and deploy once through the fork's path before the merge.

Record the opt-out in the fork's divergence notes: later upstream commits that touch the deploy path are fork-owned from now on.
