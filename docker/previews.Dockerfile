FROM caddy:2.11-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
COPY previews.Caddyfile /etc/caddy/Caddyfile
RUN PREVIEW_HOST_PATTERN=localhost PREVIEW_PREFIX=app caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
