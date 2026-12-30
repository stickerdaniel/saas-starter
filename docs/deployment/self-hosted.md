# Self-hosted

The deploy stack runs production on your own Docker host: the web app as a Docker Swarm service, and the backend on Convex Cloud or on your own Convex backend. `prod` deploys through the same workflow as on [Cloudflare Workers](cloudflare.md): the gates `Prepare` and `AfterPush`, the Convex push and the probe stay the same. The same stack runs previews on Docker, alongside the Worker previews in [Preview deployments](previews.md). Many stages share one [preview host](#preview-host).

## Prerequisites

Do this once per host. The stack keeps none of it in its state.

1. Install Docker Engine 29 or newer. The web service caps its swap with `--memory-swap`, which the engine accepts from API 1.52 on.
2. Create a deploy user in the `docker` group.
3. Run `docker swarm init --advertise-addr 127.0.0.1`. The stack declares no swarm: destroying one would stop every service on the engine.
4. Point the DNS records of `SITE_URL`, and for a managed backend of `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_SITE_URL`, at the host. Open ports 80 and 443.
5. Create an SSH key for the deploy user, and read the host key with `ssh-keyscan app.example.com`.

The stack state stays in Cloudflare (`Cloudflare.state()`), so the `production` environment also holds `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. The state store is a Worker with two secrets: the account needs a `workers.dev` subdomain, and the token the permissions `Workers Scripts: Edit` and `Secrets Store: Edit`.

## Configuration

### Targets

Four settings in [`infra/product.ts`](../../infra/product.ts) choose the targets:

| Setting                      | Values                       | Effect                                                                                                                                                               |
| ---------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hosting.production.web`     | `'cloudflare'` or `'docker'` | `'docker'` ships the web app as a Swarm service on your host                                                                                                         |
| `hosting.production.backend` | `'cloud'` or `'selfHosted'`  | `'selfHosted'` pushes the functions to your own Convex backend                                                                                                       |
| `backend.form`               | `'managed'` or `'external'`  | `'managed'`: the stack runs the backend container. `'external'`: you run it.                                                                                         |
| `web.proxy`                  | `'caddy'` or `'external'`    | `'caddy'`: the stack runs Caddy with TLS. `'external'`: your proxy joins the network, as in [Custom domains](custom-domains.md#custom-domain-docker-host-with-caddy) |

A managed backend needs `web: 'docker'` with `proxy: 'caddy'`. Convex Cloud as the backend keeps the Convex inputs of [Cloudflare Workers](cloudflare.md#zone-inputs): `CONVEX_ACCESS_TOKEN` and `CONVEX_PROJECT_ID`.

### `infra/product.ts`

| Field                        | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `web.memory`, `web.swap`     | memory limit of each web task and the swap on top of it. `'0'` turns swap off.                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `web.init`, `web.log`        | Docker's init process in each task, and the log driver with its options                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `backend.image`              | the Convex backend image by digest                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `backend.memory`             | memory limit of the backend container. The stack sets the same swap limit, so the backend never swaps. The kernel kills a backend at its limit, and the 4-worker preview suite peaks at 2.1 GiB, so the default is `'4g'`.                                                                                                                                                                                                                                                                      |
| `backend.environment`        | upstream backend variables, for example `MAX_ISOLATE_WORKERS`. The stack refuses the names it sets itself.                                                                                                                                                                                                                                                                                                                                                                                      |
| `backend.previewEnvironment` | upstream backend variables that only a preview build adds, so production never reads them. The backend stops a query or mutation after 1 second of wall-clock time in its own code, without database calls and module setup, so time spent waiting for a CPU counts. The 4-vCPU rehearsal runner also runs the web task and 4 browsers, so the default `DATABASE_UDF_USER_TIMEOUT_SECONDS: '5'` gives its functions 5 seconds. The Cloudflare preview keeps the 1 second limit of Convex Cloud. |
| `backend.postgres`           | `undefined` keeps the database in SQLite on the backend volume. `{ requireSsl }` uses `CONVEX_POSTGRES_URL`.                                                                                                                                                                                                                                                                                                                                                                                    |
| `backend.convexEnv`          | Convex variables a preview build passes from the job environment to the backend                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `preview.maxStages`          | maximum stages a [preview host](#limits) holds at once, and the number of its [addresses](#addresses)                                                                                                                                                                                                                                                                                                                                                                                           |
| `preview.expireAfterDays`    | days without a change before the daily cleanup destroys a stage on a [preview host](#limits)                                                                                                                                                                                                                                                                                                                                                                                                    |

The stack also sets the backend's stop signal `SIGINT` with a 30 second grace period, a healthcheck on `/version`, the restart policy `unless-stopped` and the systemd annotation `MemorySwapMax=uint64 0`, which keeps the swap cap across a `systemctl daemon-reload`. The web task's swap cap has no such annotation and returns to the engine default after a reload.

### Variables

Set these in the `production` environment.

| Variable                       | Form     | Value                                                                                                                              |
| ------------------------------ | -------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `DEPLOY_SSH_KEY`               | both     | secret, the private key of the deploy user                                                                                         |
| `DEPLOY_SSH_KNOWN_HOSTS`       | both     | the `ssh-keyscan` line of the host                                                                                                 |
| `DEPLOY_DOCKER_ENDPOINT`       | both     | Docker endpoint of the host, for example `host=ssh://deploy@app.example.com`                                                       |
| `SITE_URL`                     | both     | public `https` origin of the app                                                                                                   |
| `CONVEX_SELF_HOSTED_URL`       | both     | public `https` origin of the backend API                                                                                           |
| `CONVEX_SELF_HOSTED_SITE_URL`  | both     | public `https` origin of the backend's HTTP actions                                                                                |
| `CONVEX_SELF_HOSTED_ADMIN_KEY` | external | secret, the admin key of your backend                                                                                              |
| `CONVEX_INTERNAL_URL`          | external | optional, the backend address the web task reads through on the host network                                                       |
| `CONVEX_INSTANCE_SECRET`       | managed  | secret, 64 hex characters from `openssl rand -hex 32`. The stack derives the admin key from it.                                    |
| `CONVEX_POSTGRES_URL`          | managed  | secret, only with `backend.postgres`                                                                                               |
| `DEPLOY_WEB_IMAGE`             | both     | optional, an image reference with digest, labelled with the deployed commit. The stack checks and deploys it, and builds no image. |
| `DEPLOY_INFRA_REVISION`        | both     | output of `bun infra/infra-revision.ts --stage prod`                                                                               |
| `DEPLOY_INFRA_CREATE`          | both     | `1` for the first deploy only, then delete it                                                                                      |

With Convex Cloud as the backend, the `CONVEX_SELF_HOSTED_*`, `CONVEX_INSTANCE_SECRET` and `CONVEX_POSTGRES_URL` rows stay empty. A managed backend serves its API and HTTP actions through the stack's Caddy, and the web task reads it over the stage network through `CONVEX_INTERNAL_URL`, which the stack sets.

`bun infra/infra-revision.ts --stage prod` reads the stage from the same variables. Run it after `bun install --frozen-lockfile --cwd infra`, with `SITE_URL`, `DEPLOY_DOCKER_ENDPOINT` and the backend variables of your form exported. On a managed backend the revision covers a hash of `CONVEX_INSTANCE_SECRET` and `CONVEX_POSTGRES_URL`, so a new value of either is an infrastructure change. On an external backend it covers `CONVEX_SELF_HOSTED_URL`, `CONVEX_SELF_HOSTED_SITE_URL` and `CONVEX_INTERNAL_URL`, so a deploy to another backend is one too.

## First deploy

A new managed backend starts with no Convex variables, so the first production deploy takes 2 runs.

1. Run the deploy with `DEPLOY_INFRA_CREATE=1`. The stack creates the network, Caddy, the backend volume and the backend container, waits until the backend logs `db metadata version up to date` and answers on its public address, and derives the admin key. `Prepare` then stops with `Missing required Convex environment variables: ...`.
2. Read the admin key from the stack state. The command reads the Cloudflare state store, so it needs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` exported. From the repository root:

   ```bash
   cd infra && bunx alchemy state read SaasStarter/prod/AdminKey --reveal
   ```

3. Set each listed variable once, as in [Backend variables](#backend-variables).

4. Delete `DEPLOY_INFRA_CREATE` and run the deploy again. `Prepare` passes, and the release continues to the push, `AfterPush` and the web service.

An external backend uses the admin key you generated for it. Set its variables as in [Backend variables](#backend-variables) before its first deploy. That first deploy, and a first deploy against Convex Cloud, runs with `DEPLOY_INFRA_CREATE=1`, which lets it create the network and, with `proxy: 'caddy'`, Caddy. With `proxy: 'caddy'` it takes 1 run. With `proxy: 'external'` the first run fails its probe until your proxy points at the new service: set up the proxy as in [Custom domains](custom-domains.md#custom-domain-docker-host-with-caddy), delete the variable and re-run the job. Delete the variable afterwards. With Convex Cloud as the backend, set the production variables in the Convex dashboard as in [Production deployment](production.md).

### Backend variables

The Convex CLI in `apps/web` targets a self-hosted backend through 2 exported variables. It refuses them while `CONVEX_DEPLOYMENT` is set, so unset it in the shell and remove it from `apps/web/.env.local` and `apps/web/.env`. From the repository root:

```bash
unset CONVEX_DEPLOYMENT
export CONVEX_SELF_HOSTED_URL=https://convex.example.com
export CONVEX_SELF_HOSTED_ADMIN_KEY='<admin key>'
cd apps/web && bunx convex env set BETTER_AUTH_SECRET '<value>'
```

Set the other required production variables of the [environment variable matrix](../reference/environment.md) the same way. `SITE_URL` and `CAPABILITY_PROFILE` belong to the stack: it writes them with every push.

## What a deploy does

The stack runs `Prepare`, builds the image from `docker/node.Dockerfile` on your engine, pushes the functions, runs `AfterPush`, then updates the service `<name>-prod-web` start-first: the new task must pass its healthcheck before the old task stops. A task that never turns healthy rolls back inside the engine, and the deploy fails. The healthcheck requests `PRODUCT.web.healthcheck`, which is `/.well-known/e2e-config.json`. That route runs the app's request handler, so a release whose handler fails every request rolls back. If your product sets its own path, use an app route that calls no backend. A static file still answers when the handler fails. A route that waits for the backend can keep a restarted task unhealthy while the backend is down. Each rollout has a time limit. The web service gets about 9 minutes. That limit is the longest time the healthcheck, stop and monitor settings allow, plus 5 minutes for an image pull. The deploy fails when a rollout runs past that limit, and the error shows the state and tasks the engine reports. The old task keeps serving. The next deploy replaces the stuck one. A failed image build stops the release before the push. A failed `AfterPush` leaves the previous web release serving.

The stack sets `SITE_URL` and `CAPABILITY_PROFILE` on the backend with the push, and gives the web task `ORIGIN`, the runtime items of `apps/web/scripts/release/deploy-env.ts` and the entries of `PRODUCT.web.environment`. With `proxy: 'caddy'`, Caddy from `docker/caddy.Dockerfile` terminates TLS for `SITE_URL`, gets the certificate, and forwards to the service. On a managed backend it also serves `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_SITE_URL`.

On a managed backend, every deploy checks the backend before the push, within 180 seconds. The check waits for `/version` inside the container, for the line `db metadata version up to date` in the container's log since its current start, and for `/version` through Caddy. After the line, it writes the stamp `/tmp/backend-ready-<start time digits>` inside the container. A later deploy of the same start finds the stamp and reads no log, so a rotated log passes. A restart or a new container has no stamp and needs its line once. The log driver keeps 100 MB. A backend that restarts on its own and then logs more than 100 MB before the next deploy has lost its line, and that deploy fails with `restart <name>-prod-backend once and deploy again`. The first deploy with this check fails the same way against a backend that started before the check existed and whose line already rotated out, because no deploy has stamped that start. In both cases, run `docker restart <name>-prod-backend` once and deploy again. An application release leaves the backend container, its volume and Caddy unchanged.

A production run deploys only the tip of `main`. When a newer commit reached `main` before the run starts its deploy, the run logs that commit and deploys nothing. A rerun of an older production run also deploys nothing when that run's `deploy.yml` passes `tip-ref`.

After the deploy, [`infra/probe.ts`](../../infra/probe.ts) requires that the served `/_app/version.json` names the deployed commit, and checks the landing page, `/api/auth/ok`, a missing asset, the image the service runs, a healthy task, a completed update and the names in the task's environment.

### Infrastructure revision

The network, Caddy with its certificate volume, and on a managed backend the backend container and its data volume outlive application releases. `DEPLOY_INFRA_REVISION` pins them: a deploy whose checkout changes any of them, a stack default included, fails before it touches the host. A deploy also fails when one of them is missing on the host, unless `DEPLOY_INFRA_CREATE=1` allows the stack to create it. On an external backend, `DEPLOY_INFRA_REVISION` also pins its addresses.

The Caddy image tag is a hash of `docker/caddy.Dockerfile`, `docker/Caddyfile` and `IMAGE_BUILD_OPTIONS` in `infra/targets/docker.ts`. A change of any of the three recreates the Caddy container and needs a new `DEPLOY_INFRA_REVISION`. A rebuild of unchanged inputs keeps the container.

### Backend upgrade

1. Back up the backend volume ([Backups](#backups)).
2. Change `backend.image` to the new digest.
3. Set `DEPLOY_INFRA_REVISION` to the output of `bun infra/infra-revision.ts --stage prod`.
4. Deploy. The stack replaces the backend container on the same volume and waits for it before the push.

The same steps apply to a change of `backend.memory` or `backend.environment`.

The backend is offline while the stack replaces its container. The web app keeps running. Its Convex calls fail during that time. The backend's public address answered no request for 0.8 to 1.0 seconds in 4 CI runs using the same image and a small test database. A new image can migrate the database when it starts. The backend stays offline until that migration ends, so an upgrade can take longer.

### Image pruning

Each deploy leaves its web image on the engine under a tag of its own, also when it builds the same commit again. With a shared tag, the new build would remove the image of the serving release, and Swarm could not start that release again. Remove the images no container uses, older than a week:

```bash
docker image prune --all --force --filter until=168h
```

### Node image

The stack builds `docker/node.Dockerfile` with the stage's build map. To build the image outside the stack, pass only public origins as build arguments; the image gets no deploy key, admin key or other credential.

```bash
docker build -f docker/node.Dockerfile -t starter-node \
  --build-arg APP_BUILD_SHA="$(git rev-parse HEAD)" \
  --build-arg PUBLIC_SITE_URL=https://app.example.com \
  --build-arg PUBLIC_CONVEX_URL=https://convex.example.com \
  --build-arg PUBLIC_CONVEX_SITE_URL=https://convex-site.example.com .
```

`APP_BUILD_SHA` also sets the image label `org.opencontainers.image.revision`. With `DEPLOY_WEB_IMAGE` set, the stack pulls the image on the engine before it pushes the functions. The deploy stops when the pull fails, when the image has no variant for the engine's platform, or when the label names a commit other than `DEPLOY_SHA`. An image built without `APP_BUILD_SHA` carries an empty label. The check refuses an empty or missing label: rebuild the image with `--build-arg APP_BUILD_SHA=<commit>`. The label states a commit and proves nothing about who built the image.

The image sets `NODE_ADAPTER=1`, builds with adapter-node and runs the server as a non-root user. The server exits with 143 after a stop, never with 0. Swarm can count exit status 0 of an unhealthy new task as a successful start and then stop the healthy previous one.

Public URLs are compiled into the frontend; rebuild to change the origin or backend. Pass private runtime settings such as `CONVEX_INTERNAL_URL` through the container environment.

Validate the production dependency tree, server modules, asset hashes and HTTP responses under Node:

```bash
docker run --rm --read-only --tmpfs /tmp \
  -v "$PWD/apps/web/scripts/validate-node-runtime.ts:/probe.ts:ro" \
  --entrypoint node starter-node /probe.ts "$(git rev-parse HEAD)" https://app.example.com
```

## Staging on a Docker host

[Staging](production.md#staging-and-promotion) runs on the targets of production:

1. Create the GitHub environment `staging` and limit its deployment branches to `main`. Never name `preview`: pull request code can read the values of that environment.
2. Give staging a Docker host of its own, or use `proxy: 'external'`. The stack's Caddy of each stage takes the ports 80 and 443.
3. Set the [variables](#variables) in the environment with values of its own, `SITE_URL` and the backend secrets included. Take `DEPLOY_INFRA_REVISION` from `bun infra/infra-revision.ts --stage staging`.
4. Set the variable: `gh variable set DEPLOY_STAGING --body staging`. Until it is set, a merge deploys production.
5. Follow [First deploy](#first-deploy) for the stage `staging`.

## Rollback

Push a revert commit to `main`, and promote it when [staging](production.md#staging-and-promotion) is on. With `DEPLOY_WEB_IMAGE` set, delete it first or point it at an image built from the revert commit. A rerun of an older production run is no rollback: once its `deploy.yml` passes `tip-ref`, it deploys nothing while `main` has moved on. The backend does not roll back with the web app: functions and migrations stay where the failed release left them, as on Cloudflare. A backend image rollback is an infrastructure change: restore the backup taken before the upgrade, then follow the upgrade steps with the old digest.

### Backups

The backend volume `<name>-prod-backend-data` holds the SQLite database, the file storage and a copy of the instance secret. Back it up with the backend stopped, or export through the backend:

```bash
cd apps/web && bunx convex export --include-file-storage --path backup.zip
```

with the variables of [Backend variables](#backend-variables) set. Without `--include-file-storage` the export leaves out the stored files. A backend on Postgres keeps its documents in that database and its stored files on the backend volume: back up both.

Restore a backup into the existing volume. A deploy refuses a volume that was removed and created again under the same name.

### Lost stack state

The state store records which resources belong to the stack. A deploy can stop with this message when the store answers but holds no record of the stage:

```text
Cannot adopt resource '<id>' (<type>): it exists in the cloud but is not owned by this stack/stage/logical-id. Re-run with `--adopt` (or wrap the effect in `adopt(true)`) to take it over.
```

The message means the resource exists and the stack has no record of owning it. These 2 kinds of resources give the message after a lost state:

| Resource                                               | Looked up by                                                                                          |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `BackendData` and `ProxyData`, the Docker volumes      | the volume names `<name>-prod-backend-data` and `<name>-prod-proxy-data`                              |
| `Backend`, the deployment with Convex Cloud as backend | the default production deployment of the project in `CONVEX_PROJECT_ID`, whatever the deployment name |

The network, the containers and the web service carry labels of the stack. A deploy takes them over without the message.

Another stack's volume with the same name gives the same message. The message alone does not prove a lost state.

The refused deploy leaves the containers, the volumes and the web release unchanged for a managed backend. The refused `ProxyData` stops only the Caddy container in a stage with an external backend and `proxy: 'caddy'`. The deploy still pushes the functions, runs `AfterPush` and publishes the web release. It then ends with an error. Existing containers and volumes stay unchanged in both cases.

1. Confirm that the stage's state is lost. Confirm that each named resource belongs to this stage.
   - Docker volumes: `docker volume inspect <volume> --format '{{json .Labels}}'` prints the stack and the stage that created the volume.
   - Convex Cloud: the message names `'Backend' (Convex.Deployment)`, not the deployment's name. Compare `CONVEX_PROJECT_ID` and the name of the production deployment in the Convex dashboard before step 2. `DEPLOY_ADOPT=1` takes over another project's production deployment if `CONVEX_PROJECT_ID` holds that project's id. The deploy then pushes this app's functions to that deployment and overwrites its `SITE_URL` and `CAPABILITY_PROFILE` environment variables.
2. Set the `production` variable `DEPLOY_ADOPT=1`. Run one deploy with the settings of the last successful deploy. The deploy takes over the named resources, records them in the state and publishes the web release. It keeps the volumes and their data.
3. Delete `DEPLOY_ADOPT`.

A stage with an external backend and an external proxy has no stack volume. Its next deploy takes over its own service and network without `DEPLOY_ADOPT`.

CI rehearses 2 forms of this recovery: a managed backend with Caddy, and an external backend with an external proxy. CI does not rehearse recovery with Convex Cloud as the backend.

The message `Docker volume '<volume>' no longer matches the recorded physical generation` is a different case. The state is present. The volume was removed and created again under its name. `DEPLOY_ADOPT` does not help there.

## Preview host

A preview host runs many preview stages on one engine. Each stage `selfhost-pr-<number>` has its own web service, backend container and backend volume. All stages share one network and one Caddy proxy, which belong to the host and not to a stage. A stage's deploy fails before it changes the engine when one of the two is missing.

The host is one trust domain. A deploy job runs the pull request's build scripts and `infra/` code with access to the Docker endpoint, which is root on the host. The containers of all stages also reach each other over the shared network, past any access check at the edge. Admit only pull requests you trust with every other preview on the host. Everyone who may push to the repository can reach every preview on the host, so give each group of people a host of its own. Keep production, its secrets and its network off the host.

**Previews under a domain with other apps are the same site as those apps.** An example is `previews.example.com` next to `app.example.com`. A page in a preview can send requests to these apps with the visitor's cookies. It can also set cookies for the whole of `example.com`. Give the previews a domain of their own as soon as somebody else's code runs in a preview.

Use a dedicated VM with no route to a private network and no credential in its instance metadata service. Enforce that outside the VM, in the provider's firewall or the network segment, because a deploy job can change every rule on the VM itself.

### Bootstrap

The VM runs Ubuntu on amd64 and accepts no connection from outside. A Cloudflare Tunnel publishes the previews and gives the jobs their way to SSH. The examples use the zone `example-previews.dev` and the origin name `origin.example-previews.dev`. Keep this order, so the origin name never answers without its WAF rule.

1. Create the gate secret and the deploy key:

   ```bash
   openssl rand -hex 32
   ssh-keygen -t ed25519 -N '' -C preview-host -f deploy_key
   ```

2. Add a custom WAF rule with the action Block to the zone, with the gate secret in place of the placeholder:

   ```text
   starts_with(lower(http.host), "origin.example-previews.dev")
   and not any(http.request.headers["x-preview-gate"][*] eq "<gate secret>")
   ```

   Without the rule everyone reaches the SSH login, and a compromised VM can serve pages to browsers under the origin name.

3. Create a tunnel with 2 routes in this order: `origin.example-previews.dev` to `ssh://localhost:22`, then `*.example-previews.dev` to `http://localhost:8088`.
4. Add 2 proxied CNAME records, `origin` and `*`, to `<tunnel id>.cfargotunnel.com`.
5. Set a password for your admin user on the VM with `sudo passwd <user>` and sign in with it once at the provider's console. Cloud images lock that password. After the next step the console is your only way to `sudo`.
6. Run [`docker/preview-host.sh`](../../docker/preview-host.sh) on the VM, from a checkout of the repository. The first argument is the VM's hostname, which stops the script on any other machine. The script reads the tunnel token from standard input:

   ```bash
   read -rs TUNNEL_TOKEN
   printf '%s\n' "$TUNNEL_TOKEN" | sudo docker/preview-host.sh <hostname> deploy_key.pub
   ```

   The script replaces `/etc/ssh/sshd_config` and drops every new connection from other machines and from containers to the VM. Afterwards SSH answers through the tunnel alone and admits only the user `deploy` with this one key. When the script stops with an error, keep your session open and run it again. The last line of its output is the host key.

7. Start the proxy with the commands below.
8. Request the origin name from outside with `curl -sS -o /dev/null -w '%{http_code}\n' https://origin.example-previews.dev/`. The answer must be 403. `nc -vz -w 5 <address of the VM> 22` from another machine must get no answer.
9. Create the `preview-host` environment on GitHub. Limit it to 2 branch name patterns: `main` for the cleanup and `refs/pull/*/merge` for the deploys of pull requests. The deploy key in it is root on the VM. Everyone who can push a branch to the repository and open a pull request from it can read the key through a changed workflow. This includes apps with write access. [Cleanup and recovery](#cleanup-and-recovery) has the steps for that case. GitHub gives no secret to a pull request from a fork.
10. Fill the environment with the values of the [environment variable reference](../reference/environment.md#github-environments).
11. Set the repository variable `DEPLOY_PREVIEW_ORIGIN` last. It switches the deploys of pull requests and the cleanup job on.

Read the host key on the VM, as the script prints it. `ssh-keyscan` cannot reach the VM, and a key read through the tunnel proves nothing about the machine behind it.

`bun infra/stage-info.ts --stage selfhost-pr-1` prints the names of the proxy commands as `network`, `proxy-container` and `product`. `PREVIEW_HOST_PATTERN` is the preview domain as a regular expression, with escaped dots. Without `--dns 127.0.0.1`, a slow DNS server holds up every preview. The other DNS options keep failed lookups out of the log.

```bash
docker network create --driver overlay --attachable saas-starter-previews
docker build --provenance=false -f docker/previews.Dockerfile -t saas-starter-previews-proxy docker
docker run -d --name saas-starter-previews-proxy --restart always \
  --log-driver local --log-opt max-size=20m --log-opt max-file=5 \
  --network saas-starter-previews --dns 127.0.0.1 --dns-search . --dns-opt ndots:1 -p 127.0.0.1:8088:8088 \
  -e PREVIEW_HOST_PATTERN='example-previews\.dev' -e PREVIEW_PREFIX=saas-starter -e PREVIEW_PORT=8088 \
  saas-starter-previews-proxy
```

The script also drops IPv4 traffic from the containers to private address ranges and to the metadata service. The internet stays reachable. The backend needs that for its signing keys and its providers. The firewall restricts the running app, not a deploy job, because a deploy job can change every rule on the VM. Docker starts only while the firewall is loaded.

On AWS and Google Cloud the VM's DNS resolver has a private address, which the containers cannot reach. Set `"dns": ["1.1.1.1"]` in `/etc/docker/daemon.json` there and restart Docker.

If the VM shares its public address with other machines, also close the mail ports 25, 465, 587 and 2525 outside the VM. Abuse from a preview can get the shared address blocked.

### Connection of the jobs

The action [`connect-host`](../../.github/actions/connect-host/action.yml) opens one SSH connection through the tunnel, and all Docker calls of the job share it. Before it connects, it requests the origin name without the gate header and goes on only after a 403 that is no bot challenge. A deleted or changed WAF rule stops the job this way.

`cloudflared access ssh` takes the gate header only as an argument. On Linux every process of the machine can read the arguments of every other one. A GitHub-hosted runner is a VM of its own for each job, so the readers are the steps of the same job. Run these jobs on no runner that other jobs share.

### Version updates

Docker and `cloudflared` get no automatic updates on the VM. [`docker/cloudflared.env`](../../docker/cloudflared.env) holds the version and the checksum of `cloudflared` for the VM and the jobs. To raise the versions, change this file, update the checkout on the VM and run the setup script again while no job uses the host:

```bash
sudo cat /etc/cloudflared/token | sudo docker/preview-host.sh "$(hostname)" deploy_key.pub
```

The script installs the newest Docker packages and keeps the stages. A Docker update restarts every container.

### Edge

The proxy speaks plain HTTP on the loopback port. Put an edge that terminates TLS in front of it, with a wildcard DNS record and a wildcard certificate for `*.example-previews.dev`. The edge must keep the `Host` header. The names never change, see [Addresses](#addresses), so an edge without wildcards can also hold one record and one certificate for each name.

| Edge                   | Fits                                     | Constraint                                                                                                                                                                            |
| ---------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cloudflare Tunnel      | a VM without another web server          | The host opens no inbound port. The free certificate covers first-level names only, so the preview domain must be a zone of its own.                                                  |
| your own reverse proxy | a network that already has an edge proxy | A wildcard certificate needs a DNS challenge. Keep its DNS credential off the preview host. A deploy job could read it. The edge needs a path to the loopback port, such as a tunnel. |

The table covers the public addresses of the previews. The jobs reach the host through the tunnel with either edge.

You can put an edge access check in front of the web app hosts `slot-*`. Leave the `convex-*` hosts open. Browsers open WebSockets to them, and the backend fetches its signing keys from them. The deploy probe sends no access token to a Docker stage, so it fails behind an access check.

### Addresses

The host has fixed addresses, `slot-1` to `slot-3`. `PRODUCT.preview.maxStages` sets their number. The job `Comment the address` in [`docker-preview.yml`](../../.github/workflows/docker-preview.yml) lists them too, because it checks out no code.

A pull request borrows an address. Its containers, its volume and its database keep the name of its stage, `selfhost-pr-<number>`.

- The first deploy takes the lowest free address.
- Later deploys keep it.
- A failed deploy also keeps it when the backend container or the web service exists.
- The cleanup removes the stage, and the address is free again.

The next pull request on the address starts with an empty database. A session of the previous pull request is not valid there.

The address is a network alias of the backend container and of the web service. The proxy finds the stage through these 2 aliases. The engine is therefore the only record of who holds an address:

```bash
docker service inspect saas-starter-selfhost-pr-1-web --format '{{json .Spec.TaskTemplate.Networks}}'
```

### Stage inputs

A stage reads 3 deploy inputs: `DEPLOY_DOCKER_ENDPOINT`, `DEPLOY_PREVIEW_ORIGIN` (for example `https://example-previews.dev`) and the secret `CONVEX_INSTANCE_SECRET`. It ignores `DEPLOY_ORIGIN`, `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_SITE_URL`. For a pull request, `infra/deploy.ts` picks the [address](#addresses) itself and passes it on as `DEPLOY_PREVIEW_SLOT`. The stage derives 3 origins from it:

| Role                | Origin                                              |
| ------------------- | --------------------------------------------------- |
| web app             | `https://slot-<n>.example-previews.dev`             |
| Convex API          | `https://convex-slot-<n>.example-previews.dev`      |
| Convex HTTP actions | `https://convex-site-slot-<n>.example-previews.dev` |

The backend fetches its signing keys from its own HTTP actions origin, so that name must resolve and answer from inside the backend container. Sign-in fails without it.

A new stage gets its routes without a proxy restart. The web app of an address that no stage holds answers 503 after 2 seconds, its `convex-*` hosts answer it after 12 seconds. Any other host answers 404.

### Proxy update

A change of `docker/previews.Caddyfile` or `docker/previews.Dockerfile` reaches the host only through these steps. Build the image again with the second bootstrap command, remove the old container with `docker rm -f saas-starter-previews-proxy`, and run the third bootstrap command again. Every preview on the host is unreachable between the last 2 steps. The stages keep running.

The proxy sends `Cloudflare-CDN-Cache-Control: no-store` with every response. Without it, Cloudflare could serve a cached image of the previous pull request under the same address.

### Limits

| Limit                          | Value                             | What happens                                                                                                                                                                                                          |
| ------------------------------ | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web task memory                | `PRODUCT.web.memory`, no swap     | The kernel kills the task. The service starts a new one.                                                                                                                                                              |
| Backend memory                 | `PRODUCT.backend.memory`, no swap | The kernel kills the backend. Docker restarts it.                                                                                                                                                                     |
| Deploys and cleanups at a time | 1                                 | Runs wait in the `deploy-preview-host` group.                                                                                                                                                                         |
| Stages per host                | `PRODUCT.preview.maxStages`       | A new stage's deploy changes nothing on the engine and ends green. The log lists the other stages by age. Any stage with an object on the engine counts. A stage that holds an address can deploy again at the limit. |
| Stage age                      | `PRODUCT.preview.expireAfterDays` | The daily cleanup destroys the stage and its data, even for an open pull request. Its address is free again. The next deploy creates it again with a new database.                                                    |
| Images and build cache         | 24 hours                          | The daily cleanup prunes images that no container uses. It also prunes unused build cache.                                                                                                                            |

Stage age starts from the newest of 3 times on the engine's clock: the last service update, a container's creation and the volume's creation. A task that Docker replaces counts as a change, for example after a crash.

`bun infra/cleanup.ts host --expire-after-days <days>` replaces the age limit for one run. The `Preview Cleanup` dispatch input `expire-after-days` passes this option. `0` destroys every `selfhost-pr-*` stage that has a service, a container or a volume. The command refuses `--expire-after-days` with `--stage`.

The prune covers the whole engine. An image's age runs from its pull or its build on that engine. Do not keep images on the engine that you need without a container.

### Cleanup and recovery

The job `Clean the preview host` in [`preview-cleanup.yml`](../../.github/workflows/preview-cleanup.yml) removes the stages of closed pull requests and frees their addresses. The [environment variable reference](../reference/environment.md#github-environments) lists the values for its `preview-host` environment. The job is skipped until the repository variable `DEPLOY_PREVIEW_ORIGIN` is set, so set that variable last.

The engine is the source of truth. The job holds no Cloudflare credential and starts with an empty stack state on the runner. It removes every service, container, volume and image tag whose name starts with `<name>-<stage>-`, and it fails if any remain.

A failed daily run opens one issue. Later failures add none while that issue is open. Close it after a green run.

When the host is lost, create a new VM and repeat steps 5 to 7 of [Bootstrap](#bootstrap). Update `DEPLOY_SSH_KNOWN_HOSTS`. The next deploy of a stage starts with an empty database.

When the host or an app with write access is compromised, first delete the pattern `refs/pull/*/merge` from the `preview-host` environment. No pull request can read the new values then. Replace these 4 together:

1. The tunnel token. Refresh it and disconnect the existing connectors. This ends the public access and the way of the jobs.
2. The gate secret, in the WAF rule and in `DEPLOY_SSH_GATE`.
3. The deploy key, in `DEPLOY_SSH_KEY`.
4. The host key. Create a new VM with steps 5 to 7 of [Bootstrap](#bootstrap) and update `DEPLOY_SSH_KNOWN_HOSTS`.

Then replace every other secret in `preview-host`. A deploy job is root on the VM and can read the tunnel token and the host key. Whoever holds both passes for the VM and receives the build contexts and the secrets of later deploys, so replacing one of them is not enough.

To remove the preview host, keep this order. The records go before the WAF rule, so the origin name is never open:

1. Dispatch `Preview Cleanup` with `retire-host`.
2. Delete the repository variable `DEPLOY_PREVIEW_ORIGIN`.
3. Delete the DNS records, then the WAF rule, then the tunnel.
4. Delete the VM, or run `sudo systemctl disable --now cloudflared` on it.
5. Delete the `preview-host` environment.

## Checks in CI

5 jobs rehearse the self-hosted targets on the runner's own engine, against a single-node swarm. In every job except `Self-hosted preview`, [`infra/selfhost.ts`](../../infra/selfhost.ts) deploys faults after the first release and writes its verdicts to the job summary.

| Job                            | Workflow                 | Stage                     | Backend                                               | Runs on                                              |
| ------------------------------ | ------------------------ | ------------------------- | ----------------------------------------------------- | ---------------------------------------------------- |
| `Self-hosted preview`          | `selfhost-rehearsal.yml` | `selfhost-suite`          | managed, preview build, preview E2E suite             | pull requests that match the trigger, forks included |
| `Self-hosted preview verdicts` | `selfhost-rehearsal.yml` | `selfhost`                | managed, preview build                                | the same                                             |
| `Self-hosted production shape` | `selfhost-rehearsal.yml` | `selfhost-external`       | external container, production build                  | the same                                             |
| `Self-hosted shared previews`  | `selfhost-rehearsal.yml` | `preview-1`, `preview-10` | managed, preview build, one shared proxy, 2 addresses | the same                                             |
| `Self-hosted web`              | `deploy.yml`             | `selfhost-web`            | Convex Cloud preview deployment                       | dispatch                                             |

`.github/workflows/selfhost-rehearsal.yml` runs on `pull_request` only. Its 4 jobs hold no secret and name no environment. They serve the app on port 8088 of `localhost` or of a name under it, which passkeys accept, and keep the stack state on the runner, encrypted with a passphrase of the run (`DEPLOY_STATE=local`). Autumn rejects their placeholder billing key, so `Self-hosted preview` skips the 2 specs that call Autumn, and the Cloudflare preview runs them. After the E2E suite, `Self-hosted preview` prints the backend's restart count, OOM state and cgroup memory events, and fails when the backend restarted or lost a process to the OOM killer. `Self-hosted preview verdicts` runs the same check after writing the verdicts. `Self-hosted shared previews` runs the bootstrap commands of [Preview host](#preview-host) and adds 2 network aliases to the proxy, because a container resolves no public name under `localhost`. The job deploys `preview-1` on `slot-1` and `preview-10` on `slot-2`. After it destroys both, it deploys `preview-10` on `slot-1`. It requires that the session of `preview-1` is not valid there. It then deploys once more without the stored state and requires the same backend container, data and session.

The Node Container workflow checks native AMD64 packaging of `docker/node.Dockerfile` with placeholder public URLs. Those checks complement the real preview E2E suite. Dependency layers cache separately from source.
