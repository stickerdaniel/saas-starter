# syntax=docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
FROM oven/bun:1.4.5-debian@sha256:3dddea58e1f8f2240eca906b023fedb944f9a8352515a35309fd0c879fe00aaa AS bun
FROM node:26-bookworm-slim@sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c AS tools
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
ENV HUSKY=0
COPY package.json bun.lock bunfig.toml .npmrc ./
COPY patches ./patches
# Install needs the manifest of each workspace the app builds from, not its source.
COPY apps/web/package.json ./apps/web/package.json
COPY packages/backend/package.json ./packages/backend/package.json
COPY packages/emails/package.json ./packages/emails/package.json
COPY packages/eslint-plugin/package.json ./packages/eslint-plugin/package.json
COPY packages/product-config/package.json ./packages/product-config/package.json
COPY packages/tooling/package.json ./packages/tooling/package.json
COPY packages/ui/package.json ./packages/ui/package.json
# Defer only source-dependent root hooks; preserve dependency lifecycle scripts.
RUN bun -e 'const p = await Bun.file("package.json").json(); delete p.scripts; await Bun.write("package.json", JSON.stringify(p));'

FROM tools AS dependencies
RUN bun install --frozen-lockfile

FROM tools AS production-dependencies
# A fresh install avoids retaining development packages from a previous layer.
RUN bun install --production --frozen-lockfile

FROM dependencies AS builder
COPY . .
ARG APP_BUILD_SHA
ARG PUBLIC_SITE_URL
ARG PUBLIC_CONVEX_URL
ARG PUBLIC_CONVEX_SITE_URL
ARG BUILD_ENV_HASH
ENV NODE_ADAPTER=1 APP_BUILD_SHA=$APP_BUILD_SHA PUBLIC_SITE_URL=$PUBLIC_SITE_URL PUBLIC_CONVEX_URL=$PUBLIC_CONVEX_URL PUBLIC_CONVEX_SITE_URL=$PUBLIC_CONVEX_SITE_URL
RUN bun run postinstall
WORKDIR /app/apps/web
RUN --mount=type=secret,id=buildenv \
	set -e; \
	if [ -f /run/secrets/buildenv ]; then \
		while IFS= read -r line || [ -n "$line" ]; do \
			case "$line" in ''|'#'*) ;; *) export "$line" ;; esac; \
		done < /run/secrets/buildenv; \
	else \
		test -n "$APP_BUILD_SHA" && test -n "$PUBLIC_SITE_URL" && test -n "$PUBLIC_CONVEX_URL" && test -n "$PUBLIC_CONVEX_SITE_URL" || exit 1; \
	fi; \
	bun run build; \
	node scripts/validate-node-runtime.ts inventory

FROM node:26-bookworm-slim@sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c AS runtime
WORKDIR /app
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=production-dependencies /app/apps/web/node_modules ./apps/web/node_modules
WORKDIR /app/apps/web
COPY --from=builder /app/apps/web/package.json ./package.json
COPY --from=builder /app/apps/web/build ./build
COPY --from=builder /app/apps/web/runtime-inventory.json ./runtime-inventory.json
COPY --from=builder /app/apps/web/runtime-imports.json ./runtime-imports.json
COPY docker/exit-status.mjs ./exit-status.mjs
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
ARG APP_BUILD_SHA
LABEL org.opencontainers.image.revision=$APP_BUILD_SHA
USER node
EXPOSE 3000
# Swarm stops an unhealthy new task and counts exit status 0 as a successful start,
# which can stop the previous task. The server therefore never exits with 0.
CMD ["node", "--import", "./exit-status.mjs", "build"]
