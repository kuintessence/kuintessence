FROM oven/bun:1.4.5-alpine AS manifests
WORKDIR /app
COPY package.json bun.lock tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/db/package.json ./packages/db/
COPY packages/proto/package.json ./packages/proto/
COPY packages/registry/package.json ./packages/registry/

FROM manifests AS runtime-deps
RUN --mount=type=bind,source=.npmrc,target=/app/.npmrc \
    bun install --production --frozen-lockfile --ignore-scripts --filter @kuintessence/registry \
    && find node_modules -exec touch -h -d @0 {} +

FROM oven/bun:1.4.5-alpine
RUN apk add --no-cache git curl ca-certificates cmd:flock
WORKDIR /app
COPY --link --from=runtime-deps /app/node_modules ./node_modules
COPY --from=runtime-deps /app/packages ./packages
COPY package.json tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY packages/db ./packages/db
COPY packages/registry ./packages/registry
ENV NODE_ENV=production \
    GIT_CONFIG_GLOBAL=/dev/null \
    GIT_CONFIG_NOSYSTEM=1
EXPOSE 3100
CMD ["bun", "packages/registry/src/index.ts"]
