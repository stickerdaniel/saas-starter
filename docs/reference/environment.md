# Environment variables

Two runtimes, two schemas, both managed by [varlock](https://github.com/nickreese/varlock) for type-safe access. `apps/web/.env.schema` covers SvelteKit (Vite), `packages/backend/.env-convex.schema` covers the Convex backend. The matrix below shows every variable and where it needs to be set.

Bun loads no default dotenv file: `env = false` heads the `bunfig.toml` of the root and of each package. A Bun process still gets the inherited environment and a file passed with `--env-file`. A dotenv file reaches a process through one of four readers:

- the Varlock graph of the two schemas
- Vite's map of the build mode (`loadEnv` in `apps/web/vite.config.ts` and `apps/web/scripts/build.ts`)
- the Convex CLI
- a parser that a script names, such as `.env.local` in `packages/backend/scripts/generate-convex.ts` or `.env.convex.local` in `apps/web/scripts/model-eval/openrouter.ts`

A launcher flag comes from the shell or the host, as in `PORTLESS_SITE_URL=http://myapp.localhost bun run dev`. The launcher flags are `DEV_VITE_PORT`, `TEST_VITE_PORT`, `PORTLESS_SITE_URL`, `E2E_OVERRIDE_SITE_URL`, `CI`, `HUSKY`, `RESET_LOCAL_BACKEND`, `ANALYZE`, and the build identifiers that a host sets, such as `WORKERS_CI`, `WORKERS_CI_BRANCH`, `WORKERS_CI_COMMIT_SHA` and `VERCEL_GIT_COMMIT_SHA`.

`✓` required | `○` optional | `·` auto-set by tooling

**Convex backend** (`.env.convex.local` for local, [dashboard](https://dashboard.convex.dev) or `bunx convex env set KEY value` for cloud, run in the workspace whose `.env.local` holds `CONVEX_DEPLOYMENT`, with `--prod` for production):

| Variable                 |                                           | Local | Preview | Prod |
| ------------------------ | ----------------------------------------- | :---: | :-----: | :--: |
| `BETTER_AUTH_SECRET`     | Session/token signing secret              |   ·   |    ✓    |  ✓   |
| `SITE_URL`               | Base URL for OAuth redirects              |   ·   |    ·    |  ✓   |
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

Set `PREVIEW_ADMIN_PASSWORD` once as a preview default (`bunx convex env default set --type preview PREVIEW_ADMIN_PASSWORD '<password>'`), new preview deployments inherit it automatically. The other preview values are set per deployment by `apps/web/scripts/deploy.ts`.

A self-hosted Convex backend reads `ISOLATE_MAX_USER_HEAP_SIZE` and `ISOLATE_MAX_HEAP_EXTRA_SIZE` from its process environment, not from `convex env`. Set both to `134217728` (128 MiB) on the backend container. With the defaults of 64 MiB working heap and 32 MiB carry-over allowance, Better Auth's bundle leaves little heap, and the backend restarts the isolate with `TooMuchMemoryCarryOver` ([convex-backend#312](https://github.com/get-convex/convex-backend/issues/312)). `bun run dev` sets both for the local backend.

**Hosting platform** (CF Workers build settings or Vercel project settings):

| Variable                       |                                                                                                                                          | Preview | Prod |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | :-----: | :--: |
| `CONVEX_DEPLOY_KEY`            | Convex production deploy key                                                                                                             |    ✓    |  ✓   |
| `CONVEX_PREVIEW_DEPLOY_KEY`    | Convex preview deploy key                                                                                                                |    ✓    |      |
| `CONVEX_MANAGEMENT_TOKEN`      | Convex team token for quota self-heal (mint at Team Settings > Access Tokens, Team ID shown on the same page)                            |    ○    |      |
| `CONVEX_PROJECT_ID`            | Numeric project id for quota self-heal (`curl -H "Authorization: Bearer $TOKEN" https://api.convex.dev/v1/teams/{teamId}/list_projects`) |    ○    |      |
| `PUBLIC_SITE_URL`              | Canonical frontend origin. Takes precedence over the platform URL in production; previews always use their own deployment URL            |    ·    |  ○   |
| `SITE_URL`                     | Cloudflare-compatible production frontend origin, mapped to `PUBLIC_SITE_URL`; separate from Convex `SITE_URL`                           |    ·    |  ○   |
| `WORKERS_NAME`                 | CF Workers only: worker name (matches `apps/web/wrangler.toml`)                                                                          |    ✓    |  ○   |
| `WORKERS_SUBDOMAIN`            | CF Workers only: account's `workers.dev` subdomain                                                                                       |    ✓    |  ○   |
| `CF_ZONE_ID`                   | CF Workers only: zone id of the custom domain, for post-deploy edge cache purge (skipped when unset)                                     |         |  ○   |
| `CF_PURGE_TOKEN`               | CF Workers only: API token with `Cache Purge`, for post-deploy edge cache purge (skipped when unset)                                     |         |  ○   |
| `NODE_ADAPTER`                 | Set to `1` to build with adapter-node for self-hosted production                                                                         |         |  ○   |
| `CONVEX_INTERNAL_URL`          | Internal Convex URL for Docker-network routing (self-hosted)                                                                             |         |  ○   |
| `TOLGEE_API_KEY`               | Tolgee CLI key for `i18n:*` and deploy-time sync (optional, skips when unset)                                                            |    ○    |  ○   |
| `PUBLIC_POSTHOG_API_KEY`       | PostHog analytics API key                                                                                                                |         |  ○   |
| `PUBLIC_POSTHOG_HOST`          | PostHog ingestion host or managed reverse proxy                                                                                          |         |  ○   |
| `PUBLIC_POSTHOG_ALLOWED_HOSTS` | Comma-separated hostnames that may send analytics; every other host stays off                                                            |         |  ○   |
| `PRODUCTION_BRANCH`            | Cloudflare only: production branch name (default: `main`)                                                                                |    ○    |  ○   |

Builds that `apps/web/scripts/deploy.ts` classifies as previews get empty PostHog key, host, and allowed-hosts values, even when the hosting platform shares build variables with production. Custom build commands are not covered, and existing previews keep their values until rebuilt.

`PUBLIC_CONVEX_URL` and `PUBLIC_CONVEX_SITE_URL` are intentionally not in this table. The build (`apps/web/scripts/deploy.ts`) derives both from `CONVEX_DEPLOY_KEY` and overwrites any value you set on the hosting platform, so setting them there has no effect. To point production at a different Convex deployment, change the deploy key, not the URL.

**GitHub Actions, preview cleanup** (repository Settings > Secrets and variables > Actions):

| Variable                  |                                                                                   | Required |
| ------------------------- | --------------------------------------------------------------------------------- | :------: |
| `CONVEX_MANAGEMENT_TOKEN` | Secret. The same team token as above, used to delete a preview when its PR closes |    ○     |
| `CONVEX_PROJECT_ID`       | Variable, not a secret. The same numeric project id                               |    ○     |

These are the same two names the hosting platform needs, set a second time for CI. Without them the `Delete Convex Preview` workflow logs that it is skipping and exits successfully, which also keeps fork PRs green.

**GitHub Actions, control runner** (repository Settings > Secrets and variables > Actions):

| Variable            |                                                                                                                                                                  | Required |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------: |
| `CI_CONTROL_RUNNER` | Variable. Runner label for the short PR metadata checks, the `Unit Tests` verifier and the Windows lifecycle runner selector. Unset, they run on `ubuntu-latest` |    ○     |

Point it at a Linux runner with `bash`, `git`, `gh` and `jq` that can run JavaScript actions and download Bun. `Regression Guard Verdict` runs a script from the pull request's own checkout, so the runner must give every job a disposable, isolated environment, with no shared writable state, host mounts or host credentials. Cleaning the workspace of a persistent runner is not enough.
