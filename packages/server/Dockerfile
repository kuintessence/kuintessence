FROM oven/bun:1.4.5-alpine AS manifests
WORKDIR /app
COPY package.json bun.lock tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/db/package.json ./packages/db/
COPY packages/proto/package.json ./packages/proto/
COPY packages/agent/package.json ./packages/agent/
COPY packages/server/package.json ./packages/server/

FROM manifests AS runtime-deps
RUN --mount=type=bind,source=.npmrc,target=/app/.npmrc \
    bun install --production --frozen-lockfile --ignore-scripts --filter @kuintessence/server \
    && find node_modules -exec touch -h -d @0 {} +

FROM oven/bun:1.4.5 AS agent-binaries
WORKDIR /app
COPY --from=manifests /app /app
RUN --mount=type=bind,source=.npmrc,target=/app/.npmrc \
    bun install --frozen-lockfile --ignore-scripts --filter @kuintessence/agent --filter @kuintessence/proto
COPY packages/proto ./packages/proto
RUN cd packages/proto && bun run generate
COPY packages/shared ./packages/shared
COPY packages/db ./packages/db
COPY packages/agent ./packages/agent
COPY scripts/build-agent-bundle.cjs ./scripts/build-agent-bundle.cjs
RUN bun scripts/build-agent-bundle.cjs /opt/kuintessence/agent unknown --compile-only \
    && touch -d @0 /opt/kuintessence/agent/kq-agent-*

FROM agent-binaries AS agent-manifest
ARG KQ_BUILD_REVISION=unknown
RUN bun scripts/build-agent-bundle.cjs /opt/kuintessence/agent "$KQ_BUILD_REVISION" --manifest-only

FROM oven/bun:1.4.5-alpine
RUN apk add --no-cache util-linux
WORKDIR /app
COPY --link --from=runtime-deps /app/node_modules ./node_modules
COPY --from=runtime-deps /app/packages ./packages
COPY package.json tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY packages/db ./packages/db
COPY packages/proto ./packages/proto
COPY --from=agent-binaries /app/packages/proto/src/generated ./packages/proto/src/generated
COPY packages/server ./packages/server
COPY authz ./authz
COPY --link --from=agent-binaries /opt/kuintessence/agent/kq-agent-* /opt/kuintessence/agent/
COPY --from=agent-manifest /opt/kuintessence/agent/manifest.json /opt/kuintessence/agent/SHA256SUMS /opt/kuintessence/agent/
ENV NODE_ENV=production
EXPOSE 3000 3001
CMD ["bun", "packages/server/src/index.ts"]
