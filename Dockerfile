# syntax=docker/dockerfile:1
# ControlARR: the web server, the web app and the helper in one image.

# The build stage runs on the machine that builds the image, whatever the image's platform is:
# its output (the bundled server and the web app) is plain JavaScript and the same everywhere.
FROM --platform=$BUILDPLATFORM node:22-alpine AS build
WORKDIR /src
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/gateway/package.json apps/gateway/
COPY apps/web/package.json apps/web/
COPY apps/mock/package.json apps/mock/
COPY apps/mobile/package.json apps/mobile/
RUN pnpm install --frozen-lockfile
COPY packages packages
COPY apps/gateway apps/gateway
COPY apps/web apps/web
RUN pnpm --filter @controlarr/web build && pnpm --filter @controlarr/gateway build

FROM node:22-alpine
LABEL org.opencontainers.image.title="ControlARR" \
      org.opencontainers.image.source="https://github.com/himtec/ControlARR" \
      org.opencontainers.image.licenses="PolyForm-Strict-1.0.0"
ENV NODE_ENV=production \
    CONTROLARR_PORT=8455 \
    CONTROLARR_DATA=/data
# The Docker client and its Compose plugin are used by the helper only, for the one action
# that the Docker API cannot do in a single call: re-creating qBittorrent from its Compose file.
RUN apk add --no-cache docker-cli docker-cli-compose \
 && printf '#!/bin/sh\nexec node /app/controlarr.mjs "$@"\n' > /usr/local/bin/controlarr \
 && chmod +x /usr/local/bin/controlarr
WORKDIR /app
COPY --from=build /src/apps/gateway/dist/controlarr.mjs ./controlarr.mjs
COPY --from=build /src/apps/web/dist ./web
COPY LICENSE THIRD-PARTY-LICENSES.md ./
VOLUME /data
EXPOSE 8455 8456
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${CONTROLARR_PORT}/api/health" >/dev/null || exit 1
# "supervise" starts two processes: the helper as root (only when the Docker socket is mounted)
# and the web server as the unprivileged user 1000. See apps/gateway/src/supervise.ts.
ENTRYPOINT ["controlarr"]
CMD ["supervise"]
