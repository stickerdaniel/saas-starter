# Environment variables

Two runtimes, two schemas, both managed by [varlock](https://github.com/nickreese/varlock) for type-safe access. `apps/web/.env.schema` covers SvelteKit (Vite), `packages/backend/.env-convex.schema` covers the Convex backend. The matrix below shows every variable and where it needs to be set.

Bun loads no default dotenv file: `env = false` heads the `bunfig.toml` of the root and of each package. A Bun process still gets the inherited environment and a file passed with `--env-file`. A dotenv file reaches a process through one of four readers:

- the Varlock graph of the two schemas
- Vite's map of the build mode (`loadEnv` in `apps/web/vite.config.ts` and `apps/web/scripts/build.ts`)
- the Convex CLI
- a parser that a script names, such as `.env.local` in `packages/backend/scripts/generate-convex.ts` or `.env.convex.local` in `apps/web/scripts/model-eval/openrouter.ts`

A launcher flag comes from the shell or the host, as in `PORTLESS_SITE_URL=http://myapp.localhost bun run dev`. The launcher flags are `DEV_VITE_PORT`, `TEST_VITE_PORT`, `PORTLESS_SITE_URL`, `E2E_OVERRIDE_SITE_URL`, `CI`, `HUSKY`, `RESET_LOCAL_BACKEND` and `ANALYZE`.

`✓` required | `○` optional | `·` auto-set by tooling

**Convex backend** (`.env.convex.local` for local, [dashboard](https://dashboard.convex.dev) or `bunx convex env set KEY value` for cloud, run in the workspace whose `.env.local` holds `CONVEX_DEPLOYMENT`, with `--prod` for production):

| Variable                 |                                           | Local | Preview | Prod |
| ------------------------ | ----------------------------------------- | :---: | :-----: | :--: |
| `BETTER_AUTH_SECRET`     | Session/token signing secret              |   ·   |    ✓    |  ✓   |
| `SITE_URL`               | Base URL for OAuth redirects              |   ·   |    ·    |  ·   |
| `RESEND_API_KEY`         | Resend API key for transactional email    |   ○   |    ✓    |  ✓   |
| `AUTH_EMAIL`             | Sender address for auth emails            |   ○   |    ✓    |  ✓   |
| `EMAIL_ASSET_URL`        | Public URL for email images (always prod) |   ○   |    ✓    |  ✓   |
| `AUTUMN_SECRET_KEY`      | Autumn billing secret key                 |   ○   |    ✓    |  ✓   |
| `OPENROUTER_API_KEY`     | OpenRouter API key for AI support chat    |   ○   |    ✓    |  ✓   |
| `AUTH_E2E_TEST_SECRET`   | Secret for E2E test mutations             |   ○   |    ○    |      |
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

A self-hosted Convex backend reads `ISOLATE_MAX_USER_HEAP_SIZE` and `ISOLATE_MAX_HEAP_EXTRA_SIZE` from its process environment, not from `convex env`. Set both to `134217728` (128 MiB) on the backend container. With the defaults of 64 MiB working heap and 32 MiB carry-over allowance, Better Auth's bundle leaves little heap, and the backend restarts the isolate with `TooMuchMemoryCarryOver` ([convex-backend#312](https://github.com/get-convex/convex-backend/issues/312)). `bun run dev` sets both for the local backend.

## GitHub environments

[`.github/workflows/deploy.yml`](../../.github/workflows/deploy.yml), its called workflow `deploy-stage.yml` and [`preview-cleanup.yml`](../../.github/workflows/preview-cleanup.yml) read these names from the GitHub environments `production`, `preview` and `fork-preview` (repository Settings > Environments). The zone inputs are the first five rows: in the starter's shared configuration all three environments hold the same account and team, in the isolated configuration `preview` and `fork-preview` hold the preview account and team (see [Cloudflare Workers](../deployment/cloudflare.md#2-create-the-github-environments)).

| Name                           | Kind     |                                                                                                                  | `production` | `preview`, `fork-preview` |
| ------------------------------ | -------- | ---------------------------------------------------------------------------------------------------------------- | :----------: | :-----------------------: |
| `CLOUDFLARE_API_TOKEN`         | secret   | Cloudflare API token, limited to the zone's account                                                              |      ✓       |             ✓             |
| `CLOUDFLARE_ACCOUNT_ID`        | secret   | Cloudflare account id of the zone                                                                                |      ✓       |             ✓             |
| `CONVEX_ACCESS_TOKEN`          | secret   | Convex team access token of the team that owns the project                                                       |      ✓       |             ✓             |
| `CONVEX_PROJECT_ID`            | variable | Numeric Convex project id                                                                                        |      ✓       |             ✓             |
| `WORKERS_SUBDOMAIN`            | variable | The account's `workers.dev` subdomain; also a repository variable for the preview comment                        |      ✓       |             ✓             |
| `SITE_URL`                     | variable | Production frontend origin; the stack sets `PUBLIC_SITE_URL` and Convex `SITE_URL` from it. Unset, `workers.dev` |      ○       |                           |
| `DEPLOY_ADOPT`                 | variable | Set for one run to adopt an existing Worker and deployment of the same name (`--adopt`)                          |      ○       |                           |
| `TOLGEE_API_KEY`               | secret   | Tolgee CLI key for the deploy-time sync (skips when unset)                                                       |      ○       |             ○             |
| `PUBLIC_SENTRY_DSN`            | variable | Sentry DSN; preview builds blank it                                                                              |      ○       |     ○ (`shape` only)      |
| `SENTRY_ORG`                   | variable | Sentry organization for the source map upload                                                                    |      ○       |     ○ (`shape` only)      |
| `SENTRY_PROJECT`               | variable | Sentry project for the source map upload                                                                         |      ○       |     ○ (`shape` only)      |
| `SENTRY_AUTH_TOKEN`            | secret   | Sentry token for the source map upload                                                                           |      ○       |     ○ (`shape` only)      |
| `PUBLIC_POSTHOG_API_KEY`       | variable | PostHog analytics API key; preview builds blank it                                                               |      ○       |                           |
| `PUBLIC_POSTHOG_HOST`          | variable | PostHog ingestion host or managed reverse proxy                                                                  |      ○       |                           |
| `PUBLIC_POSTHOG_ALLOWED_HOSTS` | variable | Comma-separated hostnames that may send analytics; every other host stays off                                    |      ○       |                           |
| `PUBLIC_SNAPDOM_PROXY_URL`     | variable | Screenshot proxy URL                                                                                             |      ○       |             ○             |
| `CF_ZONE_ID`                   | variable | Zone id of the custom domain, for the post-deploy edge cache purge (skipped when unset)                          |      ○       |                           |
| `CF_PURGE_TOKEN`               | secret   | API token with `Cache Purge`, for the post-deploy edge cache purge (skipped when unset)                          |      ○       |                           |
| `AUTH_E2E_TEST_SECRET`         | secret   | Secret for E2E test mutations; the same value as the Convex preview default                                      |              |             ○             |

The stage workflow also reads the repository variables `E2E_RUNNER`, `E2E_PUBLIC_SHARDS` and `E2E_MAX_PARALLEL`, which size the E2E jobs, and the repository secrets `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`, the Cloudflare Access service token that the probe, the E2E jobs and the Lighthouse audit send to previews behind Access. The public E2E lanes and the audit run without an environment, so these two stay repository secrets. The audit removes both values from its uploaded reports. `PUBLIC_CONVEX_URL` and `PUBLIC_CONVEX_SITE_URL` are not in this table: the stack derives both from the deployment it manages.

Builds of every stage except `prod` and `shape` get empty PostHog and Sentry values, even when the environment holds them.

**Self-hosted production** (see [Self-hosted production](../deployment/self-hosted.md)):

| Name                           | Where                      |                                                                      |
| ------------------------------ | -------------------------- | -------------------------------------------------------------------- |
| `CONVEX_SELF_HOSTED_URL`       | shell of the release gates | URL of your Convex backend                                           |
| `CONVEX_SELF_HOSTED_ADMIN_KEY` | shell of the release gates | Admin key of your Convex backend                                     |
| `CONVEX_INTERNAL_URL`          | container environment      | Internal Convex URL for Docker-network routing (optional)            |
| `NODE_ADAPTER`                 | set by the Node image      | `1` marks a self-hosted build, which then requires `PUBLIC_SITE_URL` |

**GitHub Actions, control runner** (repository Settings > Secrets and variables > Actions):

| Variable            |                                                                                                                                                                  | Required |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------: |
| `CI_CONTROL_RUNNER` | Variable. Runner label for the short PR metadata checks, the `Unit Tests` verifier and the Windows lifecycle runner selector. Unset, they run on `ubuntu-latest` |    ○     |

Point it at a Linux runner with `bash`, `git`, `gh` and `jq` that can run JavaScript actions and download Bun. `Regression Guard Verdict` runs a script from the pull request's own checkout, so the runner must give every job a disposable, isolated environment, with no shared writable state, host mounts or host credentials. Cleaning the workspace of a persistent runner is not enough.
