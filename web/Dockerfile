# ---- Stage 1: Build client & server ----
FROM node:22-slim AS builder

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json tsconfig.server.json vite.config.ts index.html ./
COPY src ./src
COPY server ./server

RUN npm run build

# ---- Stage 2: Production runtime ----
FROM node:22-slim AS runner

WORKDIR /app

# 安装 ffmpeg（含 ffprobe，用于流探测与 MKV/AC3 无损转封装）和 curl（健康检查）
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
ENV PORT=7979
ENV HOST=0.0.0.0
ENV TVBOX_DATA_DIR=/app/data

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/dist-server ./dist-server
COPY server/catnode-bootstrap.cjs ./server/catnode-bootstrap.cjs

RUN mkdir -p /app/data
VOLUME ["/app/data"]

EXPOSE 7979

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://127.0.0.1:${PORT}/api/health || exit 1

CMD ["node", "dist-server/index.js"]
