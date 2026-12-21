FROM caddy:2.11-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
COPY Caddyfile /etc/caddy/Caddyfile
RUN SITE_ADDRESS=:80 WEB_UPSTREAM=web caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile && \
	SITE_ADDRESS=:80 WEB_UPSTREAM=web CONVEX_ADDRESS=:3210 CONVEX_SITE_ADDRESS=:3211 CONVEX_UPSTREAM=backend \
	caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
