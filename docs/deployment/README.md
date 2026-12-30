# Deployment

**Start on free tiers. Deploy to Cloudflare Workers, or your own Docker host.**

Each stage of the [Alchemy](https://alchemy.run) stack in [`infra/alchemy.run.ts`](../../infra/alchemy.run.ts) has a web target and a backend target. `hosting` in [`infra/product.ts`](../../infra/product.ts) picks both, once for production and once for previews:

| Part    | Hosted                                 | Self-hosted                                        |
| ------- | -------------------------------------- | -------------------------------------------------- |
| Web app | Cloudflare Worker, `web: 'cloudflare'` | Docker Swarm service on your host, `web: 'docker'` |
| Backend | Convex Cloud, `backend: 'cloud'`       | your own Convex backend, `backend: 'selfHosted'`   |
| Guide   | [Cloudflare Workers](cloudflare.md)    | [Self-hosted](self-hosted.md)                      |

The starter ships the hosted pair for production and previews. The web target is a configuration switch: both forms serve the same origin and read the same backend. The backend target is a data move: a new backend starts empty, and the stack moves no data. A self-hosted backend that the stack runs needs the Docker web target. Pull request previews need the hosted pair: the preview comment posts a `workers.dev` URL, and the preview cleanup checks a Worker and a Convex deployment.

Deployment is push-driven. [`.github/workflows/deploy.yml`](../../.github/workflows/deploy.yml) deploys every push to `main` as stage `prod` and every pull request as stage `pr-<number>`. With a [staging stage](production.md#staging-and-promotion), a push to `main` deploys `staging`, and you put a tested commit live by hand. Each stage is one run of the stack: the backend of the stage, the release gates around the Convex push, and the web app built from `apps/web`. The workflow passes the stack its credentials from a GitHub environment, and the stack gives the frontend the Convex URLs of the stage's backend.

| Page                                                 | Covers                                                                          |
| ---------------------------------------------------- | ------------------------------------------------------------------------------- |
| [Cloudflare Workers](cloudflare.md)                  | The Worker and Convex Cloud targets, their GitHub environments, the cache purge |
| [Self-hosted](self-hosted.md)                        | The Docker host, the self-hosted Convex backend, upgrades and backups           |
| [Preview deployments](previews.md)                   | One stage per pull request, fork approval, branch protection, cleanup           |
| [Production deployment](production.md)               | Production on either target, the first admin, the Resend webhook                |
| [Custom domains](custom-domains.md)                  | Cloudflare DNS, Cloudflare for SaaS, Caddy, and cache headers                   |
| [Environment variables](../reference/environment.md) | Every variable and where it is set                                              |
