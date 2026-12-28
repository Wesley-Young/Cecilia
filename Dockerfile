# syntax=docker/dockerfile:1

FROM --platform=$BUILDPLATFORM node:24-alpine AS builder

WORKDIR /src

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/model/package.json ./packages/model/
COPY packages/plugin-sdk/package.json ./packages/plugin-sdk/
COPY packages/core/package.json ./packages/core/
COPY packages/rpc/package.json ./packages/rpc/
COPY packages/server/package.json ./packages/server/
RUN npm install -g "$(node -p "require('./package.json').packageManager")"

RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    ELECTRON_SKIP_BINARY_DOWNLOAD=1 \
    pnpm install --frozen-lockfile --ignore-scripts --filter @acidify/cecilia-server... --store-dir /pnpm/store

COPY scripts/stage-server-deps.mjs ./scripts/
COPY packages/model/tsconfig.json ./packages/model/
COPY packages/model/src ./packages/model/src
COPY packages/plugin-sdk/src ./packages/plugin-sdk/src
COPY packages/core/tsconfig.json ./packages/core/
COPY packages/core/src ./packages/core/src
COPY packages/rpc/tsconfig.json ./packages/rpc/
COPY packages/rpc/src ./packages/rpc/src
COPY packages/server/tsconfig.json packages/server/tsdown.config.ts ./packages/server/
COPY packages/server/src ./packages/server/src

RUN pnpm build:server \
    && node scripts/stage-server-deps.mjs /runtime \
    && mkdir -p /runtime-data

FROM node:24-alpine AS runtime

ENV NODE_ENV=production \
    CECILIA_SERVER_HOST=0.0.0.0 \
    CECILIA_SERVER_PORT=4422 \
    CECILIA_DATA_DIR=/data

LABEL org.opencontainers.image.title="cecilia-server" \
      org.opencontainers.image.description="Standalone headless HTTP/2 daemon for Cecilia" \
      org.opencontainers.image.source="https://github.com/Wesley-Young/Cecilia" \
      org.opencontainers.image.licenses="GPL-3.0-only"

COPY --from=builder --chown=node:node /runtime /app
COPY --from=builder --chown=node:node /runtime-data /data

USER node
WORKDIR /data

VOLUME ["/data"]
EXPOSE 4422

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e 'const h2=require("node:http2"),p=process.env.CECILIA_SERVER_PORT||"4422",t=process.env.CECILIA_SERVER_TOKEN?.trim(),s=h2.connect(`${process.env.CECILIA_TLS_CERT?"https":"http"}://127.0.0.1:${p}`,{rejectUnauthorized:false});const fail=()=>{s.destroy();process.exit(1)};s.setTimeout(3000,fail);s.on("error",fail);const r=s.request({":path":"/api/core/health",...(t?{authorization:`Bearer ${t}`}:{})});r.setTimeout(3000,fail);r.on("response",h=>{const c=h[":status"];s.close();process.exit(c===200||(!t&&c===401)?0:1)});r.on("error",fail);r.end();'

ENTRYPOINT ["node", "/app/index.mjs"]
