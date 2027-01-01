# Run the e2e tests

## Default — isolated local stack

```
bun run test:e2e
```

Spawns `bun run dev:test`, which boots an isolated local Convex backend on a separate
state dir (`.convex/<branch>...e2e-<hash>/`) and a deterministic per-project vite test
port (see `scripts/dev-ports.ts`). Safe to run alongside `bun run dev`. The first run
creates the `AUTH_E2E_TEST_SECRET` of that backend in
`.convex/<state dir>.auth-e2e-test-secret`, and later runs read it there. A value in the
shell or in `apps/web/.env.test` replaces it. The output of the server is in
`.convex/.test-server.log`. When the setup fails or the server exits during a run, the run
stops and shows the last lines. One run at a time uses a checkout, and a second one stops with a message. See
`AGENTS.md` → Testing Guidelines → "Local e2e isolation".

### After a killed run

A killed run leaves its list of created data. For the local test backend the list lies in
`.convex/<state dir>/owned/`, and the next run on the same branch deletes that data first.
`RESET_LOCAL_BACKEND=true bun run test:e2e` deletes the backend and the list together. After a
killed run against a deployed backend, the list lies in `e2e/.auth/owned/`. The next run stops and
prints the command that deletes the data.

A killed Playwright can also leave the test server running. The next run then ends with
`http://localhost:<port> is already used`. Find the process that listens on that port and stop
it. Its backend stops with it:

```
ss -ltnp 'sport = :<port>'                      # Linux
lsof -nP -iTCP:<port> -sTCP:LISTEN              # macOS
Get-NetTCPConnection -LocalPort <port> -State Listen   # Windows, column OwningProcess
kill <pid>                                      # Windows: Stop-Process <pid>
```

## Targeting a developer-managed deployment

To point the suite at a CF preview, staging environment, or your own remote Convex
deployment instead of the isolated local stack:

```
E2E_OVERRIDE_SITE_URL=https://your-preview.example.com \
PUBLIC_CONVEX_URL=https://your-deployment.convex.cloud \
bun run test:e2e
```

When `E2E_OVERRIDE_SITE_URL` is set, playwright skips the local `dev:test` webServer,
`baseURL`/`SITE_URL` use the override, and the Convex resolver falls through to
`PUBLIC_CONVEX_URL` (the local `.test-backend-url` file is ignored). Make sure
`AUTH_E2E_TEST_SECRET` in the shell or in `apps/web/.env.test` matches the secret on the
target backend.
