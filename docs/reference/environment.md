# Environment variables

Two runtimes, two schemas, both managed by [varlock](https://github.com/nickreese/varlock) for type-safe access. `apps/web/.env.schema` covers SvelteKit (Vite), `packages/backend/.env-convex.schema` covers the Convex backend. The matrix below shows every variable and where it needs to be set.

Bun loads no default dotenv file: `env = false` heads the `bunfig.toml` of the root and of each package. A Bun process still gets the inherited environment and a file passed with `--env-file`. A dotenv file reaches a process through one of four readers:

- the Varlock graph of the two schemas
- Vite's map of the build mode (`loadEnv` in `apps/web/vite.config.ts` and `apps/web/scripts/build.ts`)
- the Convex CLI
- a parser that a script names, such as `.env.local` in `packages/backend/scripts/generate-convex.ts` or `.env.convex.local` in `apps/web/scripts/model-eval/openrouter.ts`

A launcher flag comes from the shell or the host, as in `PORTLESS_SITE_URL=http://myapp.localhost bun run dev`. `HUSKY=0` keeps `bun install` from setting the Git hooks path. The launcher flags are `DEV_VITE_PORT`, `TEST_VITE_PORT`, `PORTLESS_SITE_URL`, `E2E_OVERRIDE_SITE_URL`, `CI`, `HUSKY`, `RESET_LOCAL_BACKEND` and `ANALYZE`.

`✓` required | `○` optional | `·` auto-set by tooling

**Convex backend** (`.env.convex.local` for local, [dashboard](https://dashboard.convex.dev) or `bunx convex env set KEY value` for Convex Cloud, run in the workspace whose `.env.local` holds `CONVEX_DEPLOYMENT`, with `--prod` for production; on a self-hosted backend `bunx convex env set KEY value` in `apps/web` as in [Backend variables](../deployment/self-hosted.md#backend-variables)):

| Variable                 |                                           | Local | Preview | Prod |
| ------------------------ | ----------------------------------------- | :---: | :-----: | :--: |
| `BETTER_AUTH_SECRET`     | Session/token signing secret              |   ·   |    ✓    |  ✓   |
| `SITE_URL`               | Base URL for OAuth redirects              |   ·   |    ·    |  ·   |
| `RESEND_API_KEY`         | Resend API key for transactional email    |   ○   |    ✓    |  ✓   |
| `AUTH_EMAIL`             | Sender address for auth emails            |   ○   |    ✓    |  ✓   |
| `EMAIL_ASSET_URL`        | Public URL for email images (always prod) |   ○   |    ✓    |  ✓   |
| `AUTUMN_SECRET_KEY`      | Autumn billing secret key                 |   ○   |    ✓    |  ✓   |
| `OPENROUTER_API_KEY`     | OpenRouter API key for AI support chat    |   ○   |    ✓    |  ✓   |
| `AUTH_E2E_TEST_SECRET`   | Secret for E2E test mutations             |   ·   |    ○    |      |
| `AUTH_GOOGLE_ID`         | Google OAuth client ID                    |   ○   |    ○    |  ○   |
| `AUTH_GOOGLE_SECRET`     | Google OAuth client secret                |   ○   |    ○    |  ○   |
| `AUTH_GITHUB_ID`         | GitHub OAuth client ID                    |   ○   |    ○    |  ○   |
| `AUTH_GITHUB_SECRET`     | GitHub OAuth client secret                |   ○   |    ○    |  ○   |
| `RESEND_WEBHOOK_SECRET`  | Resend webhook signing secret             |   ○   |    ○    |  ○   |
| `AUTUMN_WEBHOOK_SECRET`  | Autumn webhook signing secret             |   ○   |    ○    |  ○   |
| `ADMIN_TIME_ZONE`        | Time zone of admin customer emails        |   ○   |    ○    |  ○   |
| `MCP_PUBLIC_ORIGIN`      | Public origin of the MCP endpoint         |   ○   |    ○    |  ○   |
| `PREVIEW_ADMIN_PASSWORD` | Password for auto-seeded preview admin    |       |    ✓    |      |

Set `PREVIEW_ADMIN_PASSWORD` once as a preview default (`bunx convex env default set --type preview PREVIEW_ADMIN_PASSWORD '<password>'`), new preview deployments inherit it automatically. The other preview values come from the project's preview default variables; the deploy stack sets `SITE_URL` and `CAPABILITY_PROFILE` per deployment.

A self-hosted Convex backend reads `ISOLATE_MAX_USER_HEAP_SIZE` and `ISOLATE_MAX_HEAP_EXTRA_SIZE` from its process environment, not from `convex env`. Both need `134217728` (128 MiB): `PRODUCT.backend.environment` in `infra/product.ts` sets them on a backend the stack runs, and an external backend needs them on its own container. With the defaults of 64 MiB working heap and 32 MiB carry-over allowance, Better Auth's bundle leaves little heap, and the backend restarts the isolate with `TooMuchMemoryCarryOver` ([convex-backend#312](https://github.com/get-convex/convex-backend/issues/312)). `bun run dev` sets both for the local backend.

## GitHub environments

[`.github/workflows/deploy.yml`](../../.github/workflows/deploy.yml), its called workflow `deploy-stage.yml` and [`preview-cleanup.yml`](../../.github/workflows/preview-cleanup.yml) read these names from the GitHub environments `production`, `preview` and `fork-preview` (repository Settings > Environments). The zone inputs are the first five rows: in the starter's shared configuration all three environments hold the same account and team, in the isolated configuration `preview` and `fork-preview` hold the preview account and team (see [Cloudflare Workers](../deployment/cloudflare.md#prerequisites)). The column Target names the targets that read a row: `Worker` or `Docker` for the web app, `Cloud`, `managed` or `external` for the backend, `any` for every target. The stack state stays in Cloudflare on every target, so the Cloudflare account rows are `any`.

| Name                           | Kind     | Target            |                                                                                                                  |    `production`    | `preview`, `fork-preview` |
| ------------------------------ | -------- | ----------------- | ---------------------------------------------------------------------------------------------------------------- | :----------------: | :-----------------------: |
| `CLOUDFLARE_API_TOKEN`         | secret   | any               | Cloudflare API token, limited to the zone's account                                                              |         ✓          |             ✓             |
| `CLOUDFLARE_ACCOUNT_ID`        | secret   | any               | Cloudflare account id of the zone                                                                                |         ✓          |             ✓             |
| `CONVEX_ACCESS_TOKEN`          | secret   | Cloud             | Convex team access token of the team that owns the project                                                       |         ✓          |             ✓             |
| `CONVEX_PROJECT_ID`            | variable | Cloud             | Numeric Convex project id                                                                                        |         ✓          |             ✓             |
| `WORKERS_SUBDOMAIN`            | variable | Worker            | The account's `workers.dev` subdomain; also a repository variable for the preview comment                        |         ✓          |             ✓             |
| `SITE_URL`                     | variable | any               | Production frontend origin; the stack sets `PUBLIC_SITE_URL` and Convex `SITE_URL` from it. Unset, `workers.dev` | ○ Worker, ✓ Docker |                           |
| `DEPLOY_ADOPT`                 | variable | any               | Set for one run to adopt an existing Worker and deployment of the same name (`--adopt`)                          |         ○          |                           |
| `PUBLIC_SENTRY_DSN`            | variable | any               | Sentry DSN; preview builds blank it                                                                              |         ○          |     ○ (`shape` only)      |
| `SENTRY_ORG`                   | variable | any               | Sentry organization for the source map upload                                                                    |         ○          |     ○ (`shape` only)      |
| `SENTRY_PROJECT`               | variable | any               | Sentry project for the source map upload                                                                         |         ○          |     ○ (`shape` only)      |
| `SENTRY_AUTH_TOKEN`            | secret   | any               | Sentry token for the source map upload                                                                           |         ○          |     ○ (`shape` only)      |
| `PUBLIC_POSTHOG_API_KEY`       | variable | any               | PostHog analytics API key; preview builds blank it                                                               |         ○          |                           |
| `PUBLIC_POSTHOG_HOST`          | variable | any               | PostHog ingestion host or managed reverse proxy                                                                  |         ○          |                           |
| `PUBLIC_POSTHOG_ALLOWED_HOSTS` | variable | any               | Comma-separated hostnames that may send analytics; every other host stays off                                    |         ○          |                           |
| `PUBLIC_SNAPDOM_PROXY_URL`     | variable | any               | Screenshot proxy URL                                                                                             |         ○          |             ○             |
| `CF_ZONE_ID`                   | variable | Worker            | Zone id of the custom domain, for the post-deploy edge cache purge (skipped when unset)                          |         ○          |                           |
| `CF_PURGE_TOKEN`               | secret   | Worker            | API token with `Cache Purge`, for the post-deploy edge cache purge (skipped when unset)                          |         ○          |                           |
| `AUTH_E2E_TEST_SECRET`         | secret   | any               | Secret for E2E test mutations; the same value as the Convex preview default                                      |                    |             ○             |
| `DEPLOY_SSH_KEY`               | secret   | Docker            | Private key of the deploy user on the Docker host                                                                |         ✓          |                           |
| `DEPLOY_SSH_KNOWN_HOSTS`       | variable | Docker            | The `ssh-keyscan` line of the Docker host                                                                        |         ✓          |                           |
| `DEPLOY_DOCKER_ENDPOINT`       | variable | Docker            | Docker endpoint of the host, for example `host=ssh://deploy@app.example.com`                                     |         ✓          |                           |
| `DEPLOY_WEB_IMAGE`             | variable | Docker            | Image reference with digest, labelled with the deployed commit; the stack checks it instead of building one      |         ○          |                           |
| `DEPLOY_INFRA_REVISION`        | variable | Docker            | Output of `bun infra/infra-revision.ts --stage prod`, pins the network, the proxy and the backend                |         ✓          |                           |
| `DEPLOY_INFRA_CREATE`          | variable | Docker            | `1` for the first deploy or after a restore, lets the stack create missing infrastructure                        |         ○          |                           |
| `CONVEX_SELF_HOSTED_URL`       | variable | managed, external | Public `https` origin of the backend API                                                                         |         ✓          |                           |
| `CONVEX_SELF_HOSTED_SITE_URL`  | variable | managed, external | Public `https` origin of the backend's HTTP actions                                                              |         ✓          |                           |
| `CONVEX_SELF_HOSTED_ADMIN_KEY` | secret   | external          | Admin key of your backend                                                                                        |         ✓          |                           |
| `CONVEX_INTERNAL_URL`          | variable | external          | Backend address the web task reads through; the stack sets it for a managed backend                              |         ○          |                           |
| `CONVEX_INSTANCE_SECRET`       | secret   | managed           | 64 hex characters; the stack derives the admin key from it                                                       |         ✓          |                           |
| `CONVEX_POSTGRES_URL`          | secret   | managed           | Postgres URL, only with `PRODUCT.backend.postgres`                                                               |         ○          |                           |

A [preview host](../deployment/self-hosted.md#preview-host) uses its own `preview-host` environment and holds no Cloudflare credential:

| Name                     | Kind                | Value                                                                                                                                                        |
| ------------------------ | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DEPLOY_SSH_KEY`         | secret              | Private key file of the deploy user in one line of base64, from `base64 < deploy_key \| tr -d '\n'`                                                          |
| `DEPLOY_SSH_GATE`        | secret              | Gate secret, the 64 hex characters of the WAF rule                                                                                                           |
| `DEPLOY_SSH_KNOWN_HOSTS` | variable            | Origin name and host key in one line, for example `origin.example-previews.dev ssh-ed25519 AAAA...`                                                          |
| `DEPLOY_DOCKER_ENDPOINT` | variable            | `host=ssh://deploy@origin.example-previews.dev`, without a port                                                                                              |
| `CONVEX_INSTANCE_SECRET` | secret              | 64 hex characters from `openssl rand -hex 32`. The stack derives the admin key of every preview backend from it.                                             |
| `BETTER_AUTH_SECRET`     | secret              | Signs the sessions of all previews                                                                                                                           |
| `PREVIEW_ADMIN_PASSWORD` | secret              | Password of the seeded admin, at most 256 characters                                                                                                         |
| `AUTUMN_SECRET_KEY`      | secret              | Test key of Autumn, or a placeholder without billing                                                                                                         |
| `OPENROUTER_API_KEY`     | secret              | OpenRouter key with a spending limit, or a placeholder without AI replies                                                                                    |
| `RESEND_API_KEY`         | secret              | Resend key, or a placeholder without emails                                                                                                                  |
| `AUTH_EMAIL`             | variable            | Sender address of the emails                                                                                                                                 |
| `EMAIL_ASSET_URL`        | variable            | Public URL of the images in emails                                                                                                                           |
| `DEPLOY_PREVIEW_ORIGIN`  | repository variable | Base origin of the previews, for example `https://example-previews.dev`. The 3 names of each [address](../deployment/self-hosted.md#addresses) are under it. |

`DEPLOY_PREVIEW_ORIGIN` is a repository variable because a job condition cannot read environment variables. The deploys of pull requests and the job `Clean the preview host` are skipped while it is unset. In `production`, `DEPLOY_SSH_KEY` holds the key file as it is, without base64. The cleanup needs only the `DEPLOY_*` values. A deploy needs all of them. A deploy job runs the pull request's code and can read every value, so use no key of production.

The stage workflow also reads the repository variables `E2E_RUNNER`, `E2E_PUBLIC_SHARDS` and `E2E_MAX_PARALLEL`, which size the E2E jobs, and the repository secrets `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`, the Cloudflare Access service token that the probe, the E2E jobs and the Lighthouse audit send to previews behind Access. The public E2E lanes and the audit run without an environment, so these two stay repository secrets. The audit removes both values from its uploaded reports. `PUBLIC_CONVEX_URL` and `PUBLIC_CONVEX_SITE_URL` are not in this table: the stack derives both from the backend of the stage.

The repository variable `E2E_FULL_SUITE` picks where a pull request runs the full E2E suite. Unset or `cloudflare`, the Cloudflare preview runs it. With `selfhost`, the `Self-hosted preview` job runs it on every pull request, and the Cloudflare preview runs only the tests tagged `@cloudflare` in one public shard. `gh variable set E2E_FULL_SUITE --body selfhost` switches, `gh variable delete E2E_FULL_SUITE` switches back.

Builds of every stage except `prod`, `staging` and `shape` get empty PostHog and Sentry values, even when the environment holds them.

The Node image of `docker/node.Dockerfile` sets `NODE_ADAPTER=1`, which marks a self-hosted build and makes `PUBLIC_SITE_URL` required. [Self-hosted](../deployment/self-hosted.md) describes the Docker and self-hosted backend rows.

**GitHub Actions, staging** (repository Settings > Secrets and variables > Actions):

| Variable         |                                                                                                                                                                                                                          | Required |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------: |
| `DEPLOY_STAGING` | Variable. Name of the GitHub environment whose values stage `staging` uses. Set, a merge deploys staging and [`Promote`](../deployment/production.md#staging-and-promotion) puts a commit live. Unset, a merge goes live |    ○     |

**GitHub Actions, control runner** (repository Settings > Secrets and variables > Actions):

| Variable            |                                                                                                                                                                  | Required |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------: |
| `CI_CONTROL_RUNNER` | Variable. Runner label for the short PR metadata checks, the `Unit Tests` verifier and the Windows lifecycle runner selector. Unset, they run on `ubuntu-latest` |    ○     |

Point it at a Linux runner with `bash`, `git`, `gh` and `jq` that can run JavaScript actions and download Bun. `Regression Guard Verdict` runs a script from the pull request's own checkout, so the runner must give every job a disposable, isolated environment, with no shared writable state, host mounts or host credentials. Cleaning the workspace of a persistent runner is not enough.
