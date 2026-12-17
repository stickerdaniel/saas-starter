# Self-hosted production

Run production on your own Node server, against a self-hosted Convex backend, with the release gates of `apps/web/scripts/release/` and the Node container. Previews keep running through the [deploy stack](previews.md).

## Release

Run these from a checkout of the commit you release. The two gates read the backend from the environment: with `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_ADMIN_KEY` set, they and the Convex CLI target your own backend.

```bash
export CONVEX_SELF_HOSTED_URL=https://convex.example.com
export CONVEX_SELF_HOSTED_ADMIN_KEY='<admin key>'
```

| Step | Directory       | Command                                                                                                        |
| ---- | --------------- | -------------------------------------------------------------------------------------------------------------- |
| 1    | repository root | `bun install --frozen-lockfile`                                                                                |
| 2    | repository root | `bun apps/web/scripts/release/prepare.ts --validate-production --managed-site-url https://app.example.com`     |
| 3    | repository root | the `docker build` command below                                                                               |
| 4    | `apps/web`      | `bunx convex env set SITE_URL https://app.example.com` and `bunx convex env set CAPABILITY_PROFILE production` |
| 5    | `apps/web`      | `bunx convex deploy`                                                                                           |
| 6    | repository root | `bun apps/web/scripts/release/after-push.ts --managed-site-url https://app.example.com`                        |
| 7    | your server     | stop the running container, then start the new image with the `docker run` command below                       |

`prepare.ts` builds the emails the backend imports, runs the Confect preflight, and checks the production Convex env as it will be after step 4. `after-push.ts` checks the two managed values as stored and runs the data migrations to completion. A failed image build stops the release before the backend changes, and a failed step 4, 5 or 6 stops it while the previous container still serves. `convex env set` has no undo, so the image build runs before it.

Set the other required Convex production variables (see the [environment variable matrix](../reference/environment.md)) on your backend before step 2.

## Node container

Build the frontend with `docker/node.Dockerfile`. Pass only public origins as build arguments; the image gets no deploy key, admin key or other credential.

```bash
docker build -f docker/node.Dockerfile -t starter-node \
  --build-arg APP_BUILD_SHA="$(git rev-parse HEAD)" \
  --build-arg PUBLIC_SITE_URL=https://app.example.com \
  --build-arg PUBLIC_CONVEX_URL=https://convex.example.com \
  --build-arg PUBLIC_CONVEX_SITE_URL=https://convex-site.example.com .
```

Start the container after the backend steps:

```bash
docker run --rm -p 3000:3000 -e ORIGIN=https://app.example.com starter-node
```

The image sets `NODE_ADAPTER=1`, builds with adapter-node and runs `node build` as a non-root user. Public URLs are compiled into the frontend; rebuild to change the origin or backend. Pass private runtime settings such as `CONVEX_INTERNAL_URL` through the container environment. Configure a reverse proxy for HTTPS and set `ORIGIN` to its public origin.

Validate the production dependency tree, server modules, asset hashes and HTTP responses under Node:

```bash
docker run --rm --read-only --tmpfs /tmp \
  -v "$PWD/apps/web/scripts/validate-node-runtime.ts:/probe.ts:ro" \
  --entrypoint node starter-node /probe.ts "$(git rev-parse HEAD)" https://app.example.com
```

The Node Container workflow checks native AMD64 packaging with placeholder public URLs. Those checks complement the real preview E2E suite. Dependency layers cache separately from source.
