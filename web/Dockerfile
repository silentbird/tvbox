# ---- Stage 1: Build client & server ----
FROM node:22-slim AS builder

ARG NPM_REGISTRY=https://registry.npmmirror.com

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm config set registry "${NPM_REGISTRY}" && npm ci

COPY tsconfig.json tsconfig.server.json vite.config.ts index.html ./
COPY public ./public
COPY src ./src
COPY server ./server

RUN npm run build

# ---- Stage 2: Production runtime ----
FROM node:22-slim AS runner

ARG APT_MIRROR=mirrors.aliyun.com
ARG NPM_REGISTRY=https://registry.npmmirror.com

WORKDIR /app

# 换 Debian 镜像源（兼容 bookworm 的 debian.sources）后安装 ffmpeg（含 ffprobe）和 curl
RUN if [ -n "$APT_MIRROR" ]; then \
      sed -i "s|deb.debian.org|${APT_MIRROR}|g; s|security.debian.org|${APT_MIRROR}|g" \
        /etc/apt/sources.list.d/debian.sources /etc/apt/sources.list 2>/dev/null || true; \
    fi \
  && apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*

# 单独拆层安装 python3 与 adb（不影响上层 ffmpeg 缓存；支持 Python 爬虫与 Linux Redroid 自动装包）
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 adb \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
ENV PORT=7979
ENV HOST=0.0.0.0
ENV TVBOX_DATA_DIR=/app/data
ENV UV_THREADPOOL_SIZE=32

COPY package.json package-lock.json ./
RUN npm config set registry "${NPM_REGISTRY}" && npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/dist-server ./dist-server
COPY server/catnode-bootstrap.cjs ./server/catnode-bootstrap.cjs
COPY server/py-spider-runner.py ./server/py-spider-runner.py
COPY server/js-spider-worker.mjs ./server/js-spider-worker.mjs
COPY server/js-spider-loader.mjs ./server/js-spider-loader.mjs
COPY server/js-lib ./server/js-lib
COPY server/reading ./server/reading

RUN mkdir -p /app/data
VOLUME ["/app/data"]

EXPOSE 7979

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://127.0.0.1:${PORT}/api/health || exit 1

CMD ["node", "dist-server/index.js"]
