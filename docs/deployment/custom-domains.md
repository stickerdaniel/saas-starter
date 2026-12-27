# Custom domains

Serve the app from your own domain: on Cloudflare Workers, with the domain's DNS on Cloudflare or elsewhere, or on your Docker host behind Caddy.

## Custom domain (Cloudflare Workers)

If your domain's DNS is on Cloudflare: CF dashboard > Workers & Pages > select Worker > Settings > Domains & Routes > Add > Custom Domain. CF creates DNS records and provisions SSL automatically. Set the variable `SITE_URL` of the `production` GitHub environment to match; the next production deploy writes it to the frontend build and to the Convex production deployment.

Once a custom domain is live, marketing pages are edge-cached (`s-maxage`). Configure the [edge cache purge](cloudflare.md#edge-cache-purge) so production deploys do not serve stale HTML.

If your domain uses external DNS, use the CF for SaaS method below.

## Custom domain without Cloudflare DNS (CF for SaaS)

CF Workers custom domains require the domain's DNS zone to be on Cloudflare. If your domain uses external DNS (e.g., registrar-managed DNS, Route 53), use [Cloudflare for SaaS](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/) (Custom Hostnames) on a CF-managed zone you control.

**Prerequisites:**

- A Cloudflare-managed zone (e.g., `proxy-zone.com` with DNS on CF)
- Your external domain (e.g., `app.yourdomain.com` on non-CF DNS)

**Steps:**

1. In your CF zone's DNS, add an originless record for the fallback origin:
   - Type: `AAAA`, Name: `saas-fallback`, Value: `100::`, Proxy: enabled

2. In **SSL/TLS > Custom Hostnames**, set the fallback origin to `saas-fallback.proxy-zone.com`

3. Add a wildcard Workers Route on the zone: `*/*` pointing to your Worker

4. Add `app.yourdomain.com` as a Custom Hostname (certificate auto-provisions via HTTP validation)

5. On your external DNS, add a CNAME: `app.yourdomain.com` pointing to `saas-fallback.proxy-zone.com`

6. For automatic cert renewal, add a DCV delegation CNAME on your external DNS:
   `_acme-challenge.app.yourdomain.com` pointing to `<token>.dcv.cloudflare.com` (shown in the Custom Hostnames dashboard)

7. Set the variable `SITE_URL` of the `production` GitHub environment to `https://app.yourdomain.com`

The originless `100::` record tells Cloudflare there is no real origin server. The wildcard Workers Route catches all traffic entering the zone (including Custom Hostname traffic) and routes it to your Worker.

## Custom domain (Docker host with Caddy)

With `web.proxy: 'caddy'` in [`infra/product.ts`](../../infra/product.ts), the stack's Caddy container gets the certificate for the host of `SITE_URL` on its own, and on a managed backend also for the hosts of `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_SITE_URL`. It keeps the certificates on the volume `<name>-prod-proxy-data`.

1. Point an `A` or `AAAA` record of each host at the Docker host, and open ports 80 and 443.
2. Set the variable `SITE_URL` of the `production` GitHub environment to `https://app.yourdomain.com`.
3. Set `DEPLOY_INFRA_REVISION` to the output of `bun infra/infra-revision.ts --stage prod`. The host of `SITE_URL` is Caddy's site address, so a new domain is an infrastructure change.
4. Deploy. The stack rebuilds the web image with the new origin and updates Caddy to the new site address. With `DEPLOY_WEB_IMAGE` set, the stack builds no web image: build that image with the new origin first, because the image compiles its public URLs in.

With `web.proxy: 'external'`, your own proxy holds the certificate. It takes over the 4 duties of [`docker/Caddyfile`](../../docker/Caddyfile):

- Join the stage network `<name>-prod` and forward to `tasks.<name>-prod-web` on port 3000. The service runs with DNS round robin, so resolve that name on every request or with a short refresh, as the `dynamic a` upstream does.
- Retry a failed upstream connection for up to 12 seconds, as `lb_try_duration 12s` does, so a `GET` that meets a stopped task during a start-first rollout reaches the new one.
- Answer a 404 under `/_app/immutable/` with `Cache-Control: no-store`. The production probe fails the deploy without it.
- Compress the pages. The web container sends them uncompressed.

## Cache headers

On Cloudflare, no zone cache tuning is needed. HTML shells ship `Cache-Control: public, no-cache`, so a returning visitor always revalidates and never boots a stale shell that points at chunk hashes a new deploy has replaced (which would render a blank page until a hard refresh). Because `no-cache` also keeps the shell out of the edge cache, the zone's Browser Cache TTL setting (which rewrites the browser-facing `max-age` of edge-cacheable responses up to its floor, 4 hours by default) never applies to it.

Caddy keeps no cache, so the app's headers reach the browser unchanged. The stack's `docker/Caddyfile` adds `Cache-Control: no-store` to a 404 under `/_app/immutable/`.

After deploying, verify the live header carries no injected `max-age`:

```bash
curl -sI https://your-domain.example/en | grep -i cache-control
# expect: public, no-cache
```
