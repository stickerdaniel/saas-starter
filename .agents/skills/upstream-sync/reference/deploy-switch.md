# The deploy switch: Workers Builds to the Alchemy stack

Tag `deploy-scripts-final` is the last upstream commit of the old deploy path (`apps/web/scripts/deploy.ts`, Workers Builds, Vercel). The next commit replaces it with `infra/` and `.github/workflows/deploy.yml`.

1. Sync to `deploy-scripts-final` and deploy it through the fork's current path.
2. Take the switch commit by a procedure below, never together with the fork's own deploy changes. A fork that releases production to its own server takes Adoption, self-hosted.

STOP and show the human this page first: every procedure changes GitHub settings and hosting outside the repository.

## Adoption

The stack adopts the existing production Worker and Convex production deployment; it does not recreate them.

### Choose a configuration

- **shared** (the starter's): all stages use one Cloudflare account and Convex team. Stage names are no security boundary: approving a `fork-preview` run trusts that code with the whole account and team, production included.
- **isolated**: `preview` and `fork-preview` use a second Cloudflare account and a Convex team that holds only the preview project. An approval reaches only those. Choose isolated when the fork accepts pull requests from people it does not trust with production.

### Steps, shared configuration

1. Merge the switch commit into a branch, not `main`.
2. From the repository root: `bun install --frozen-lockfile`, then `bun install --frozen-lockfile --cwd infra`.
3. Set the product identity:
   - `PRODUCT.name` in `infra/product.ts`: the `name` of `apps/web/wrangler.toml` at the tag.
   - `CONVEX_PROJECT_ID`: the numeric id of the Convex project that holds production.
   - `WORKERS_SUBDOMAIN`: the Workers Builds build variable of that name.
4. Create GitHub environments `production` (deployment branch `main` only), `preview`, and `fork-preview` (required reviewers). Give all three the same values:
   - secrets `CLOUDFLARE_API_TOKEN` (limited to the account), `CLOUDFLARE_ACCOUNT_ID`, `CONVEX_ACCESS_TOKEN` (team access token of the project's team)
   - variables `CONVEX_PROJECT_ID`, `WORKERS_SUBDOMAIN`
5. Also set `WORKERS_SUBDOMAIN` as a repository variable; the report job runs without an environment. The first deploy bootstraps the state store Worker `alchemy-state-store` on the account; it holds every stage.
6. Move the Workers Builds variable `SITE_URL` to a `production` variable `SITE_URL`.
7. Move the old builder's variables into `production` under the same names: secrets `SENTRY_AUTH_TOKEN`, `CF_PURGE_TOKEN`; variables `PUBLIC_SENTRY_DSN`, `SENTRY_ORG`, `SENTRY_PROJECT`, `PUBLIC_POSTHOG_API_KEY`, `PUBLIC_POSTHOG_HOST`, `PUBLIC_POSTHOG_ALLOWED_HOSTS`, `PUBLIC_SNAPDOM_PROXY_URL`, `CF_ZONE_ID`. Move the repository secret `AUTH_E2E_TEST_SECRET` into `preview` and `fork-preview`. Keep `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` as repository secrets. `CONVEX_DEPLOY_KEY`, `CONVEX_PREVIEW_DEPLOY_KEY`, `CONVEX_MANAGEMENT_TOKEN`, `WORKERS_NAME` and `PRODUCTION_BRANCH` are unused after the switch.
8. In the Convex dashboard, check the project's preview default variables: `BETTER_AUTH_SECRET`, `RESEND_API_KEY`, `AUTH_EMAIL`, `EMAIL_ASSET_URL`, `AUTUMN_SECRET_KEY`, `OPENROUTER_API_KEY`, `PREVIEW_ADMIN_PASSWORD`, and `AUTH_E2E_TEST_SECRET` with the environment's value.
9. Open the pull request and wait for a green `Preview` run (it deploys `pr-<number>` and runs E2E).
10. Freeze merges into `main`. Wait until no Workers Builds or Vercel build of `main` is active.
11. Disable Workers Builds builds: give each trigger the build watch path exclude `*` (Settings > Builds); disconnect only after the first production deploy is verified. Disable the Vercel Git builds. To clear the pull request's stale failed `Workers Builds` check, push a commit that changes a file.
12. Leave `required` as the only required check.
13. Set the `production` variable `DEPLOY_ADOPT=1`, then merge. The push to `main` deploys `prod` with `--adopt`.
14. Verify: `/_app/version.json` on the production origin names the merge commit, `/.well-known/e2e-config.json` names the Worker version the job printed, and the Convex production deployment keeps its name.
15. Delete `DEPLOY_ADOPT` and end the freeze.

An abort before step 13 re-enables the builder of step 11. Between steps 11 and 13, `main` has no deploy; merge nothing.

### Steps, isolated configuration

Shared steps, except:

- Step 3: in `preview` and `fork-preview`, `CONVEX_PROJECT_ID` names the preview team's project and `WORKERS_SUBDOMAIN` the preview account's subdomain.
- Step 4: `preview` and `fork-preview` hold the preview account's token and id and the preview team's access token; `production` holds the production ones.
- Step 5: the repository variable holds the preview subdomain. Each account bootstraps its own `alchemy-state-store`: preview's holds the `pr-*`, `shadow` and `shape` stages, production's holds `prod`.
- Step 7: `shape` takes its Sentry values from `preview`; use a test project or leave them empty.
- Step 8: set the preview defaults on the preview project, with test credentials only.

## Adoption, self-hosted

1. Sync on a branch, not `main`, to an upstream commit whose `infra/product.ts` holds `backend.form`. Keep releasing production by hand until step 9.
2. From the repository root: `bun install --frozen-lockfile`, then `bun install --frozen-lockfile --cwd infra`.
3. In `infra/product.ts`, set `PRODUCT.name`, `hosting.production` to `{ web: 'docker', backend: 'selfHosted' }`, `backend.form` to `'external'` (the backend keeps its data), and `web.proxy` to `'external'` when the host's own reverse proxy keeps ports 80 and 443, otherwise `'caddy'`.
4. Bootstrap the host as in `docs/deployment/self-hosted.md#prerequisites`.
5. Enable GitHub Actions, do Adoption steps 4, 5 and 8, set the secret `AUTH_E2E_TEST_SECRET` in `preview` and `fork-preview`, and add to `production` every `external` and `both` row of `docs/deployment/self-hosted.md#variables`.
6. Prepare the shell as in `docs/deployment/self-hosted.md#backend-variables`, then run `bunx convex env get SITE_URL` and `bunx convex env get CAPABILITY_PROFILE` in `apps/web`. If they differ from the `SITE_URL` origin and `production`, set the `production` variable `DEPLOY_ADOPT=1`.
7. Open the pull request and wait for a green `Preview` run.
8. Freeze merges into `main`. Wait until no manual release runs.
9. Merge.
10. With `web.proxy: 'external'`, the `Production` job fails its probe. Run `docker run --rm --network <name>-prod curlimages/curl:8.11.1 -fsS http://tasks.<name>-prod-web:3000/_app/version.json` on the host until it names the merge commit, set up the proxy as in `docs/deployment/custom-domains.md#custom-domain-docker-host-with-caddy`, delete `DEPLOY_INFRA_CREATE`, and re-run the `Production` job.
11. Verify: the `Production` job is green, `/_app/version.json` on the production origin names the merge commit, `docker service ls` lists `<name>-prod-web` with 1/1 replicas, and an existing account signs in. Then stop the old web container.
12. Delete `DEPLOY_INFRA_CREATE` and `DEPLOY_ADOPT`, and end the freeze.

An abort before step 9 leaves the manual path serving. Between steps 8 and 9, `main` has no deploy; merge nothing.

## Opt-out

The fork takes the rest of the switch commit and owns the old deploy path from then on.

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

3. Also take these files and their tests from the tag, because the switch removed things the old path reads from them: `apps/web/scripts/build-target.ts`, `apps/web/vite.config.ts`, `apps/web/scripts/build.ts`, `apps/web/scripts/app-version.ts`, `apps/web/scripts/sentry-options.ts`, `apps/web/scripts/sync-locales.ts`, `apps/web/scripts/e2e-ci.ts`, `apps/web/scripts/e2e-ci.fixtures.ts`, `apps/web/e2e/utils/preview-bypass.ts`, `apps/web/e2e/global-setup.ts`, `apps/web/src/lib/server/build-identity.ts`, `apps/web/src/lib/server/auth-proxy.ts`, `apps/web/e2e/utils/request-evidence.ts`, `apps/web/scripts/release/deploy-env.ts`, `apps/web/scripts/release/__fixtures__/execution.ts`, `apps/web/.env.schema`, `apps/web/src/varlock-env.d.ts`, `.github/actions/e2e-run/action.yml`, `scripts/required-checks.ts`, `.github/workflows/required-checks.yml`.
4. Restore these `apps/web/package.json` dependencies from the tag: `wrangler`, `@sveltejs/adapter-cloudflare` with its Renovate hold below 8.0.3, `@sveltejs/adapter-auto`, `@sveltejs/adapter-vercel`. Run `bun install`.
5. Disable `.github/workflows/deploy.yml`, `deploy-stage.yml` and `preview-cleanup.yml` in GitHub Actions but keep the files; `scripts/check-reduced-export.ts` reads `deploy-stage.yml`.
6. Keep `PRODUCT.name` in `infra/product.ts` equal to `name` in `apps/web/wrangler.toml`.
7. Run the whole-project checks of [ci-gotchas.md](ci-gotchas.md) and deploy once through the fork's path before the merge.

Record the opt-out in the fork's divergence notes: later upstream commits that touch the deploy path are fork-owned.
