# Deployment

**Start on free tiers. Deploy to Cloudflare Workers, or your own Node server.**

Deployment is push-driven. [`.github/workflows/deploy.yml`](../../.github/workflows/deploy.yml) deploys every push to `main` as stage `prod` and every pull request as stage `pr-<number>`. Each stage is one run of the [Alchemy](https://alchemy.run) stack in [`infra/alchemy.run.ts`](../../infra/alchemy.run.ts): a Convex deployment, the release gates around the Convex push, and a Cloudflare Worker built from `apps/web`. The workflow passes the stack its credentials from a GitHub environment, and the stack derives the frontend's Convex URLs from the deployment it manages.

| Page                                                 | Covers                                                                   |
| ---------------------------------------------------- | ------------------------------------------------------------------------ |
| [Cloudflare Workers](cloudflare.md)                  | The deploy stack, its GitHub environments and the edge cache purge       |
| [Preview deployments](previews.md)                   | One stage per pull request, fork approval, branch protection, cleanup    |
| [Production deployment](production.md)               | Production variables, deploys, the first admin, the Resend webhook       |
| [Self-hosted production](self-hosted.md)             | The release gates against your own Convex backend and the Node container |
| [Custom domains](custom-domains.md)                  | Cloudflare DNS, Cloudflare for SaaS, and cache headers                   |
| [Environment variables](../reference/environment.md) | Every variable and where it is set                                       |
