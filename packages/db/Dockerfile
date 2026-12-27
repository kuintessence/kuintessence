FROM oven/bun:1.4.5-alpine AS manifests
WORKDIR /app
COPY package.json bun.lock tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/db/package.json ./packages/db/
COPY packages/proto/package.json ./packages/proto/

FROM manifests AS runtime-deps
RUN --mount=type=bind,source=.npmrc,target=/app/.npmrc \
    bun install --production --frozen-lockfile --ignore-scripts --filter @kuintessence/db \
    && find node_modules -exec touch -h -d @0 {} +

FROM oven/bun:1.4.5-alpine
WORKDIR /app
COPY --link --from=runtime-deps /app/node_modules ./node_modules
COPY --from=runtime-deps /app/packages ./packages
COPY package.json tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY packages/db ./packages/db

WORKDIR /app/packages/db
CMD ["bun", "run", "src/pg/migrate.ts"]
