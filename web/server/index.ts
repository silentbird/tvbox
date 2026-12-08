import dns from 'node:dns';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 解决 Node 22 在双栈/跨境网络下 Happy Eyeballs 默认 250ms 超时导致 api.tmdb.org / image.tmdb.org 报 ETIMEDOUT
dns.setDefaultResultOrder('ipv4first');
net.setDefaultAutoSelectFamilyAttemptTimeout(5000);
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import { registerApiRoutes } from './routes/api.js';
import { isAuthenticated } from './services/auth.js';
import { catNodeRuntime } from './services/catnode.js';
import { configService } from './services/config.js';
import { jarBridgeService } from './services/jarBridge.js';
import { liveDanmakuHub } from './services/live/danmakuHub.js';
import { siteHealthService } from './services/siteHealth.js';
import { siteProbeJobService } from './services/siteProbeJob.js';
import { store } from './services/store.js';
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
  if (!isAuthenticated(req)) {
    const acceptsHtml = String(req.headers.accept || '').includes('text/html');
    if (req.method === 'GET' && acceptsHtml) {
      reply.redirect('/');
      return;
    }
    reply.code(401).send({ error: '请先登录 TVBox Web 后再访问配置中心' });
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
    if (lower === 'host' || lower === 'connection' || lower === 'content-length') continue;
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
  await app.register(cors, { origin: true, credentials: true });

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

  // 启动时异步恢复上次配置（不阻塞 HTTP 监听）
  void configService.initFromSaved();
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
