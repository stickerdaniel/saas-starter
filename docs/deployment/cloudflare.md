# Cloudflare Workers

The deploy stack in [`infra/alchemy.run.ts`](../../infra/alchemy.run.ts) deploys the app to [Cloudflare Workers](https://developers.cloudflare.com/workers/) and its backend to [Convex](https://convex.dev) Cloud. This is the target pair of `hosting` in [`infra/product.ts`](../../infra/product.ts) with `web: 'cloudflare'` and `backend: 'cloud'`, which the starter ships for production and previews. [`.github/workflows/deploy.yml`](../../.github/workflows/deploy.yml) runs the stack on every push to `main` and every pull request; nothing builds on Cloudflare's side.

## Prerequisites

- A Cloudflare account. Its `workers.dev` subdomain names every Worker URL.
- A Convex team that owns the project.
- Three GitHub environments (repository Settings > Environments):

| Environment    | Used by                                                                                   | Protection                                      |
| -------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `production`   | the `prod` deploy on a push to `main`                                                     | deployment branches: `main` only                |
| `preview`      | pull requests from this repository, the `shape` stage, and [preview cleanup](previews.md) | none                                            |
| `fork-preview` | pull requests from forks                                                                  | required reviewers: the maintainers who approve |

The starter uses the **shared configuration**: all three environments hold the same Cloudflare account and the same Convex team, and every stage lives in the same state store under its own stage name. Stage names and state namespaces separate the stages; they are no security boundary. An approved fork run holds credentials that reach production, so an approval in `fork-preview` trusts that code with the whole account and team.

A project can choose the **isolated configuration** instead: `preview` and `fork-preview` hold a second Cloudflare account and a Convex team that holds only the preview project, with test credentials in its default variables. The workflows stay the same; only the values in the environments differ. An approved fork run then reaches the preview account and team only. [`.agents/skills/upstream-sync/reference/deploy-switch.md`](../../.agents/skills/upstream-sync/reference/deploy-switch.md) lists the steps of both.

## Configuration

### Worker name

`bun run setup` renames `PRODUCT.name` in `infra/product.ts`. Rename it by hand otherwise. The name is the production Worker's name and the prefix of every preview Worker.

### Zone inputs

Each environment needs these values. The deploy job fails with `Set <name> in the <environment> environment.` when one is empty.

| Name                    | Kind     | Value                                                                                                                                 |
| ----------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`  | secret   | API token limited to the account, with the permissions of a Worker deploy and of the Alchemy state store (a Worker and Secrets Store) |
| `CLOUDFLARE_ACCOUNT_ID` | secret   | Account id from the dashboard's Workers & Pages overview                                                                              |
| `CONVEX_ACCESS_TOKEN`   | secret   | Convex team access token (Team Settings > Access Tokens) of the team that owns the project                                            |
| `CONVEX_PROJECT_ID`     | variable | Numeric project id (`curl -H "Authorization: Bearer $CONVEX_ACCESS_TOKEN" https://api.convex.dev/v1/teams/{teamId}/list_projects`)    |
| `WORKERS_SUBDOMAIN`     | variable | The account's `workers.dev` subdomain, e.g. `daniel-ce4`                                                                              |

Set `WORKERS_SUBDOMAIN` once more as a repository variable: the job that writes the preview comment runs without an environment and posts only a `workers.dev` URL on that subdomain. In the isolated configuration, that is the preview account's subdomain.

The other names the workflows read are optional and listed in the [environment reference](../reference/environment.md#github-environments).

### Convex default variables for previews

Each preview Convex deployment starts with the project's default variables. Set them in the Convex dashboard > Project Settings > Default Environment Variables with only Preview/Development checked (not Production):

`BETTER_AUTH_SECRET`, `RESEND_API_KEY`, `AUTH_EMAIL`, `EMAIL_ASSET_URL`, `AUTUMN_SECRET_KEY`, `OPENROUTER_API_KEY`, `PREVIEW_ADMIN_PASSWORD`

Add `AUTH_E2E_TEST_SECRET` with the same value as the environment secret for E2E tests on previews.

## First deploy

Push to `main`. The first deploy creates the Worker and uses the project's production Convex deployment. An existing Worker of the same name, made by another tool, is adopted only with the repository or environment variable `DEPLOY_ADOPT=1` for that first run; remove the variable afterwards.

Run the stack by hand only for a stage no workflow run is writing:

```bash
bun install --frozen-lockfile
bun install --frozen-lockfile --cwd infra
bun infra/deploy.ts --stage pr-123
```

## What a deploy does

`bun infra/deploy.ts --stage <stage>` deploys one stage. In order, the stack:

1. creates or updates the Convex deployment of the stage (`prod` uses the project's production deployment, every other stage a preview deployment named after the stage),
2. mints a deploy key for the release gates that expires 30 minutes after the job's timeout,
3. runs `apps/web/scripts/release/prepare.ts` (email build, Confect preflight, and on the production builds of `prod` and `shape` the production env check),
4. builds `apps/web` with the stage's build map through [`infra/web-build.ts`](../../infra/web-build.ts), runs its `postbuild` checks and checks the Worker modules and assets against Cloudflare's limits,
5. pushes the Convex functions and sets `SITE_URL` and `CAPABILITY_PROFILE` on the deployment,
6. runs `apps/web/scripts/release/after-push.ts` (env checks, admin seed, data migrations),
7. uploads the built Worker and its assets.

A failed build stops the deploy before the Convex push, so functions, data and the served Worker stay unchanged. A failed `after-push.ts` stops it before the upload, so the previous Worker version keeps serving.

A production run deploys only the tip of `main`. When a newer commit reached `main` before the run starts its deploy, the run logs that commit and deploys nothing. A rerun of an older production run also deploys nothing when that run's `deploy.yml` passes `tip-ref`.

The Worker of `prod` is named after `PRODUCT.name` in [`infra/product.ts`](../../infra/product.ts); every other stage gets `<name>-<stage>`. Its `workers.dev` URL is `https://<worker>.<WORKERS_SUBDOMAIN>.workers.dev`. Alchemy keeps the stack state in a Cloudflare state store on the account (`Cloudflare.state()`), one store for all stages.

The Worker reads its environment from bindings the stack uploads: non-sensitive values as Worker variables, `@sensitive` ones as Worker secrets, and the resolved varlock graph as the secret `__VARLOCK_ENV`, which the SSR bundle reads at boot. Only the runtime items of `apps/web/scripts/release/deploy-env.ts` reach the Worker; deploy credentials and build-only values stay off it. The Cloudflare build embeds no env in the bundle, so resolved secrets never land in the Worker script (which is API-readable and archived per version). An adapter-node build has no upload step, so there the resolved env is serialized into the bundle, with `@sensitive` values stripped out of it (`apps/web/scripts/strip-varlock-secrets.ts`).

After the deploy, [`infra/probe.ts`](../../infra/probe.ts) requires that the served `/_app/version.json` names the deployed commit and `/.well-known/e2e-config.json` names the uploaded Worker version, and checks the landing page, `/api/auth/ok`, a missing asset, the Worker's bindings and compatibility flags, and that the Worker's stack state holds no deploy credential.

### Edge cache purge

Once a custom domain is live, marketing pages are edge-cached (`s-maxage`), so a production deploy would otherwise serve stale HTML for up to an hour. The `prod` deploy purges the zone's cache after the deployed version answers, when the `production` environment holds `CF_ZONE_ID` (variable, the zone id from the domain's Overview page) and `CF_PURGE_TOKEN` (secret, an API token with `Zone > Cache Purge`). Without them the purge is skipped. A failed purge request is retried up to 3 times. When the last one fails too, the run shows a warning and the deploy stays green.

Set up the custom domain itself as described in [Custom domains](custom-domains.md).

## Rollback

Push a revert commit to `main`. A rerun of an older production run is no rollback: once its `deploy.yml` passes `tip-ref`, it deploys nothing while `main` has moved on. The push deploys the reverted tree as a new release through the same steps. The backend does not roll back with the Worker: functions and migrations stay where the failed release left them, and the revert pushes the previous functions again.

## Checks in CI

| Job                                        | Workflow                         | Stage                               | Runs on                                                               |
| ------------------------------------------ | -------------------------------- | ----------------------------------- | --------------------------------------------------------------------- |
| `Preview`                                  | `deploy.yml`                     | `pr-<number>`                       | pull requests from this repository, with the E2E suite and Lighthouse |
| `Fork preview`                             | `deploy.yml`                     | `pr-<number>`                       | fork pull requests, after a maintainer approves the run               |
| `Production shape`                         | `deploy.yml`                     | `shape`                             | pull requests that change the deploy path, and dispatch               |
| `Production`                               | `deploy.yml`                     | `prod`                              | a push to `main`                                                      |
| `Diagnostics rehearsal`, `Shape rehearsal` | `alchemy-adoption-rehearsal.yml` | `prod` in the `preview` environment | dispatch                                                              |
| `Recovery rehearsal`                       | `alchemy-adoption-rehearsal.yml` | `shadow`                            | dispatch                                                              |

Every deploy job runs the probe above. `Production shape` deploys a production build into the `preview` environment, then [`infra/sequence.ts`](../../infra/sequence.ts) plants a failing `postbuild` and requires that the deploy stops before the Convex push. [Preview deployments](previews.md) covers the triggers, the order of runs and the cleanup.
