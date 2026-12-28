import dns from 'node:dns';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const brotliCompressAsync = promisify(zlib.brotliCompress);
const gzipAsync = promisify(zlib.gzip);
const COMPRESSIBLE_CT_RE =
  /^(?:text\/|application\/(?:json|javascript|ecmascript|xml|wasm)|image\/svg\+xml)/i;

// 静态资源压缩内存 LRU 缓存（按 encoding + ETag 索引，index.html 与 /assets/* 仅压缩一次，后续 <0.2ms 直接返回 Buffer）
const STATIC_COMP_MAX_BYTES = 24 * 1024 * 1024;
const STATIC_COMP_MAX_ITEMS = 64;
const staticCompressedCache = new Map<string, Buffer>();
let staticCompressedBytes = 0;

function putStaticCompressedCache(key: string, buf: Buffer): void {
  if (buf.byteLength > 4 * 1024 * 1024) return;
  const prev = staticCompressedCache.get(key);
  if (prev) {
    staticCompressedBytes -= prev.byteLength;
    staticCompressedCache.delete(key);
  }
  while (
    staticCompressedCache.size >= STATIC_COMP_MAX_ITEMS ||
    staticCompressedBytes + buf.byteLength > STATIC_COMP_MAX_BYTES
  ) {
    const oldestKey = staticCompressedCache.keys().next().value;
    if (!oldestKey) break;
    const old = staticCompressedCache.get(oldestKey);
    staticCompressedCache.delete(oldestKey);
    if (old) staticCompressedBytes -= old.byteLength;
  }
  staticCompressedCache.set(key, buf);
  staticCompressedBytes += buf.byteLength;
}

async function readStreamToBuffer(stream: Readable, maxBytes: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) {
      stream.destroy();
      return null;
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total);
}

// 解决 Node 22 在双栈/跨境网络下 Happy Eyeballs 切换过慢或过快问题：优先 IPv4，单 IP 1.5s 无响应即切换备用 IP
dns.setDefaultResultOrder('ipv4first');
net.setDefaultAutoSelectFamilyAttemptTimeout(1500);
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import { registerApiRoutes } from './routes/api.js';
import { requestAccount } from './services/auth.js';
import { catNodeRuntime } from './services/catnode.js';
import { configService } from './services/config.js';
import { fetchDoubanCategory } from './services/douban.js';
import { getShortsOverview } from './services/shorts.js';
import { jarBridgeService } from './services/jarBridge.js';
import { liveDanmakuHub } from './services/live/danmakuHub.js';
import { getLiveRecommend } from './services/live/index.js';
import { siteHealthService } from './services/siteHealth.js';
import { siteProbeJobService } from './services/siteProbeJob.js';
import { store } from './services/store.js';
import { tmdbService } from './services/tmdb.js';
import { transcodeService } from './services/transcode.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 7979);
const HOST = process.env.HOST || '0.0.0.0';

async function proxyToCatNode(
  req: import('fastify').FastifyRequest,
  reply: import('fastify').FastifyReply,
  targetPath: string,
): Promise<void> {
  // 公网部署开启 TVBOX_PASSWORD 时，必须拦截未登录访问 /website 配置中心，保护网盘 Cookie/Token
  const user = requestAccount(req);
  if (!user) {
    const acceptsHtml = String(req.headers.accept || '').includes('text/html');
    if (req.method === 'GET' && acceptsHtml) {
      reply.redirect('/');
      return;
    }
    reply.code(401).send({ error: '请先登录 TVBox Web 后再访问配置中心' });
    return;
  }

  if (user.role !== 'admin') {
    reply.code(403).send({ error: '仅管理员可使用配置中心' });
    return;
  }

  if (!catNodeRuntime.baseURL) {
    try {
      await catNodeRuntime.ensureRecovered();
    } catch {
      // 未加载过配置或重启失败时返回 503
    }
  }
  const base = catNodeRuntime.baseURL;
  if (!base) {
    reply.code(503).send({ error: 'CatNode 配置包尚未启动，请先在设置页加载 CatNode 配置源' });
    return;
  }

  const targetUrl = new URL(targetPath, base);
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (!v) continue;
    const lower = k.toLowerCase();
    if (lower === 'host' || lower === 'connection' || lower === 'content-length' || lower === 'x-tvbox-token') continue;
    if (lower === 'cookie') {
      headers[k] = String(v).split(';').filter(item => !item.trim().startsWith('tvbox_auth=')).join(';');
      continue;
    }
    headers[k] = Array.isArray(v) ? v.join(', ') : v;
  }

  let body: string | Uint8Array | undefined;
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.body !== undefined) {
    if (typeof req.body === 'string') {
      body = req.body;
    } else if (Buffer.isBuffer(req.body)) {
      body = new Uint8Array(req.body);
    } else {
      body = JSON.stringify(req.body);
      headers['content-type'] = 'application/json';
    }
  }

  try {
    const upstream = await fetch(targetUrl, {
      method: req.method,
      headers,
      body,
      redirect: 'manual',
    });

    reply.code(upstream.status);
    upstream.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (lower === 'transfer-encoding' || lower === 'content-encoding' || lower === 'content-length') {
        return;
      }
      reply.header(key, value);
    });
    const buf = Buffer.from(await upstream.arrayBuffer());
    reply.send(buf);

    // 在 /website 配置中心保存网盘 Cookie 或完成扫码登录后，后台自动同步给运行中的 Android JAR 桥接
    if (
      upstream.ok &&
      req.method !== 'GET' &&
      req.method !== 'HEAD' &&
      /^\/website\/api\/(?:credential\/|pan115\/|pan189\/|pan123\/|new139\/|thunder|uc\b|login\/poll)/.test(
        targetPath,
      )
    ) {
      const shouldSync =
        !targetPath.startsWith('/website/api/login/poll') ||
        buf.toString('utf8').includes('"status":"success"');
      if (shouldSync) {
        void jarBridgeService.syncPanCookies().catch(() => {});
      }
    }
  } catch (err) {
    reply.code(502).send({ error: err instanceof Error ? err.message : '转发 CatNode 失败' });
  }
}

async function main(): Promise<void> {
  const app = Fastify({
    logger: { level: process.env.LOG_LEVEL || 'warn' },
    bodyLimit: 64 * 1024 * 1024,
    trustProxy: true,
    // 高于 cloudflared / 常见反代默认的 90s 空闲连接超时，避免复用即将关闭的长连接导致 POST 偶发 Failed to fetch
    keepAliveTimeout: 120_000,
  });

  await app.register(cookie);

  // 零依赖 HTTP Brotli/Gzip 响应压缩（覆盖前端 JS/CSS 静态资源与 /api/* JSON 接口，跳过音视频/图片代理与 SSE）
  app.addHook('onSend', async (req, reply, payload) => {
    if (
      payload === null ||
      payload === undefined ||
      req.method === 'HEAD' ||
      reply.statusCode < 200 ||
      reply.statusCode === 204 ||
      reply.statusCode === 304 ||
      reply.getHeader('content-encoding')
    ) {
      return payload;
    }
    const url = req.url;
    if (
      url.startsWith('/api/proxy/') ||
      url.startsWith('/api/play/') ||
      url.startsWith('/api/music/stream') ||
      url.startsWith('/website')
    ) {
      return payload;
    }
    const ct = String(reply.getHeader('content-type') || '');
    if (!COMPRESSIBLE_CT_RE.test(ct) || ct.toLowerCase().includes('text/event-stream')) {
      return payload;
    }
    const acceptEnc = String(req.headers['accept-encoding'] || '').toLowerCase();
    const useBr = acceptEnc.includes('br');
    const useGzip = !useBr && acceptEnc.includes('gzip');
    if (!useBr && !useGzip) {
      return payload;
    }

    const encoding = useBr ? 'br' : 'gzip';
    const existingVary = String(reply.getHeader('vary') || '');
    if (!existingVary.toLowerCase().includes('accept-encoding')) {
      reply.header('Vary', existingVary ? `${existingVary}, Accept-Encoding` : 'Accept-Encoding');
    }

    if (typeof payload === 'string' || Buffer.isBuffer(payload)) {
      const rawBuf = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload;
      if (rawBuf.byteLength < 1024) {
        return payload;
      }
      const compressed = useBr
        ? await brotliCompressAsync(rawBuf, {
            params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
          })
        : await gzipAsync(rawBuf, { level: 6 });
      reply.header('Content-Encoding', encoding);
      reply.header('Content-Length', compressed.byteLength);
      return compressed;
    }

    if (payload instanceof Readable) {
      const etag = String(reply.getHeader('etag') || '');
      const contentLen = Number(reply.getHeader('content-length') || 0);
      // 静态构建资源（带 ETag 且 1KB~4MB）：命中内存预压缩缓存直接秒返，避免每次重复流式 Brotli 压缩
      if (etag && contentLen >= 1024 && contentLen <= 4 * 1024 * 1024) {
        const cacheKey = `${encoding}:${etag}`;
        const hit = staticCompressedCache.get(cacheKey);
        if (hit) {
          payload.destroy();
          staticCompressedCache.delete(cacheKey);
          staticCompressedCache.set(cacheKey, hit);
          reply.header('Content-Encoding', encoding);
          reply.header('Content-Length', hit.byteLength);
          return hit;
        }
        const rawBuf = await readStreamToBuffer(payload, 4 * 1024 * 1024);
        if (rawBuf) {
          const compressed = useBr
            ? await brotliCompressAsync(rawBuf, {
                params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 },
              })
            : await gzipAsync(rawBuf, { level: 6 });
          putStaticCompressedCache(cacheKey, compressed);
          reply.header('Content-Encoding', encoding);
          reply.header('Content-Length', compressed.byteLength);
          return compressed;
        }
      }
      reply.removeHeader('content-length');
      reply.header('Content-Encoding', encoding);
      const compressor = useBr
        ? zlib.createBrotliCompress({
            params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
          })
        : zlib.createGzip({ level: 6 });
      return payload.pipe(compressor);
    }

    return payload;
  });

  // 兼容经由 Cloudflare Tunnel / HTTP2 反代转发的无 body POST（可能携带 Transfer-Encoding: chunked 且无 Content-Type，或空 JSON body）
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const text = typeof body === 'string' ? body.trim() : '';
    if (!text) {
      done(null, {});
      return;
    }
    try {
      done(null, JSON.parse(text));
    } catch (err) {
      done(err as Error, undefined);
    }
  });
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body ?? '');
    done(null, buf.length > 0 ? buf : undefined);
  });

  await registerApiRoutes(app, PORT);

  // 反代 CatNode 配置中心（/website 及其接口，方便在网页里直接配网盘 Cookie/Token）
  app.all('/website', (req, reply) => proxyToCatNode(req, reply, req.url));
  app.all('/website/*', (req, reply) => proxyToCatNode(req, reply, req.url));
  app.all('/catnode/*', (req, reply) => {
    const stripped = req.url.replace(/^\/catnode/, '') || '/';
    return proxyToCatNode(req, reply, stripped);
  });

  // 生产模式托管 Vite 构建后的前端静态资源
  const distDir = path.resolve(__dirname, '../dist');
  if (fs.existsSync(distDir)) {
    await app.register(fastifyStatic, {
      root: distDir,
      prefix: '/',
      wildcard: false,
      cacheControl: false,
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('index.html')) {
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    });

    app.setNotFoundHandler((req, reply) => {
      if (
        req.url.startsWith('/api/') ||
        req.url.startsWith('/assets/') ||
        req.url.startsWith('/website') ||
        req.url.startsWith('/catnode/')
      ) {
        reply.header('Cache-Control', 'no-store');
        reply.code(404).send({ error: 'Not Found' });
        return;
      }
      reply.header('Cache-Control', 'no-store, no-cache, must-revalidate');
      return reply.sendFile('index.html');
    });
  }

  // 启动时异步恢复上次配置（不阻塞 HTTP 监听），完成后顺带静默预热短剧总览
  void configService
    .initFromSaved()
    .then(() => getShortsOverview())
    .catch(() => {});
  // 启动后静默预热首页默认 TMDB/豆瓣发现榜单（命中磁盘缓存则瞬出，过期则后台静默刷新）
  void Promise.allSettled([
    tmdbService.discover('trending', 1),
    fetchDoubanCategory('hot', 1),
  ]);
  // 延迟 2s 静默预热直播大厅热门榜，避免抢占首屏启动资源，同时让点进直播页瞬出
  setTimeout(() => {
    void getLiveRecommend('all', 'all', 1).catch(() => {});
  }, 2000).unref();
  // Docker / Redroid 模式下自动通过 ADB 安装 APK 并拉起 SpiderBridgeService
  jarBridgeService.initAutoBootstrap();
  // 启动站点定期健康体检调度器（仅在用户开启定时体检时触发）
  siteProbeJobService.initScheduler();

  const shutdown = () => {
    store.flushSync();
    siteHealthService.saveNow();
    liveDanmakuHub.shutdownAll();
    transcodeService.shutdownAll();
    catNodeRuntime.shutdown();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ port: PORT, host: HOST });
  console.log(`[tvbox-web] 服务已启动: http://127.0.0.1:${PORT}`);
}

main().catch(err => {
  console.error('[tvbox-web] 启动失败:', err);
  process.exit(1);
});
