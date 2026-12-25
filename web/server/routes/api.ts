import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { aiMatcherService } from '../services/aiMatcher.js';
import {
  checkLoginRateLimit,
  clearAuthCookie,
  clearLoginFailures,
  isAuthenticated,
  isPasswordEnabled,
  recordLoginFailure,
  setAuthCookie,
  verifyPassword,
  verifyResourceToken,
} from '../services/auth.js';
import { catNodeRuntime } from '../services/catnode.js';
import { configService, isSiteExecutable } from '../services/config.js';
import { jarBridgeService } from '../services/jarBridge.js';
import { danmakuService } from '../services/danmaku.js';
import {
  subtitleService,
  type SubtitleLangFilter,
  type SubtitleProviderId,
} from '../services/subtitles.js';
import {
  fetchDoubanCategory,
  fetchDoubanFilter,
  getDoubanCategories,
} from '../services/douban.js';
import { getShortsList, getShortsOverview } from '../services/shorts.js';
import { parserService } from '../services/parser.js';
import {
  isDirectMediaStreamUrl,
  probeMediaStreamOnServer,
  type ServerHlsProbeResult,
} from '../services/hlsProbe.js';
import { proxyService, SsrfBlockedError } from '../services/proxy.js';
import { ratingsService } from '../services/ratings.js';
import { siteHealthService, type SearchTier } from '../services/siteHealth.js';
import { siteProbeJobService } from '../services/siteProbeJob.js';
import { runSitePoolSearch } from '../services/siteSearchRunner.js';
import { sourceStore, type SourceStoreEntry } from '../services/sourceStore.js';
import { spiderService } from '../services/spider.js';
import { BUILTIN_PANSOU_SITE_KEY, BUILTIN_PANSOU_SITE_NAME, pansouService } from '../services/pansou.js';
import { tmdbScanJobService, type ScanJobMode } from '../services/tmdbScanJob.js';
import { store } from '../services/store.js';
import { matchEpisodesBatch, parseTitle, tmdbService } from '../services/tmdb.js';
import { formatTmdbEpisodeTitle, mixedVarietyRefs, resolveEpisodeByRef } from '../shared/episodes.js';
import { registerLiveRoutes } from './liveApi.js';
import { registerMusicRoutes } from './musicApi.js';
import { getShellLatestRelease } from '../services/shellRelease.js';
import { transcodeService, type TranscodeMode } from '../services/transcode.js';
import type {
  DanmakuSettings,
  DoubanSortBy,
  JarBridgeSettings,
  PanSouSettings,
  SiteCleanAction,
  SitePrefs,
  SiteProbeMode,
  SiteProbeScope,
  StoredState,
  TMDBDiscoverSortBy,
  TMDBMediaType,
  WatchHistoryItem,
  WatchStatus,
  WatchStatusSettings,
} from '../types.js';

const __apiFilename = fileURLToPath(import.meta.url);
const __apiDirname = path.dirname(__apiFilename);

function isPublicDirectUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      !host ||
      host === 'localhost' ||
      host === '::1' ||
      host === 'host.docker.internal' ||
      host.endsWith('.local') ||
      host.endsWith('.localhost') ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** 零依赖生成标准 PKZIP（STORE 模式），用于动态打包下载浏览器直连扩展 */
function buildStoredZip(files: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const data = file.data;
    const sum = crc32(data);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(sum, 14);
    localHeader.writeUInt32LE(data.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(sum, 16);
    centralHeader.writeUInt32LE(data.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + data.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function resolveExtensionSourceDir(): string | null {
  const candidates = [
    path.resolve(__apiDirname, '../../dist/direct-play-extension'),
    path.resolve(__apiDirname, '../../public/direct-play-extension'),
    path.resolve(process.cwd(), 'dist/direct-play-extension'),
    path.resolve(process.cwd(), 'public/direct-play-extension'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'manifest.json'))) {
      return dir;
    }
  }
  return null;
}

function getLanAddresses(port: number): string[] {
  const interfaces = os.networkInterfaces();
  const urls: string[] = [];
  for (const entries of Object.values(interfaces)) {
    for (const item of entries ?? []) {
      if (item.family === 'IPv4' && !item.internal) {
        urls.push(`http://${item.address}:${port}`);
      }
    }
  }
  return urls;
}

const BENIGN_BROWSER_HEADERS = new Set([
  'accept',
  'accept-language',
  'accept-encoding',
  'connection',
  'cache-control',
  'pragma',
  'range',
  'upgrade-insecure-requests',
  'dnt',
  'host',
]);

const SPECIAL_UA_PATTERN =
  /quark|ucbrowser|netdisk|baidu|aliyundrive|alipan|115|pikpak|tvbox|okhttp|dalvik|exoplayer|androidxmedia3|media3|vlc|potplayer|lavf|ffmpeg|curl|wget|python|node|dart|flutter/i;

/** 判断是否包含浏览器无法自带/跨域伪造的必需请求头（Cookie / Referer / 特殊客户端 UA 等） */
function requiresProxyHeaders(headers?: Record<string, string>): boolean {
  if (!headers) return false;
  for (const [rawKey, rawVal] of Object.entries(headers)) {
    const val = (rawVal ?? '').trim();
    if (!val) continue;
    const key = rawKey.toLowerCase();
    if (BENIGN_BROWSER_HEADERS.has(key)) continue;
    if (key === 'user-agent') {
      if (/mozilla\/5\.0/i.test(val) && !SPECIAL_UA_PATTERN.test(val)) {
        continue;
      }
      return true;
    }
    return true;
  }
  return false;
}

// 旧记录只保存了源站编号。只读本地缓存，避免历史页逐条请求站点或改写续播进度。
function withHistoryTitle(item: WatchHistoryItem): WatchHistoryItem {
  if (item.episodeTitle || item.tmdbType !== 'tv' || !item.tmdbId || !item.episodeName || !/^\d+$/.test(item.episodeName)) {
    return item;
  }
  const season = item.tmdbSeason ?? 1;
  const meta = tmdbService.getCachedTvSeason(item.tmdbId, season);
  if (!meta?.genreIds?.includes(10764) || !meta.specials?.length) return item;
  const info = sourceStore.get('tv', item.tmdbId)?.seasons?.[String(season)]?.find(
    src => src.siteKey === item.siteKey && src.vodInfo.vod_id === item.vodId,
  )?.vodInfo;
  if (!info) return item;
  const source = item.playFlag
    ? info.sources.find(s => s.flag === item.playFlag)
    : info.sources[item.sourceIndex];
  if (!source || source.episodes[item.episodeIndex]?.name !== item.episodeName) return item;
  const key = `${item.siteKey}|${info.vod_name}|${item.tmdbId}|S${season}`;
  const manual = store.getEpisodeOverrides(key)[item.episodeName];
  const ref = manual ?? mixedVarietyRefs(source.episodes.map(e => e.name), meta)?.[item.episodeIndex];
  const ep = resolveEpisodeByRef(meta, ref);
  return ep && ref ? { ...item, episodeTitle: formatTmdbEpisodeTitle(ep, ref.startsWith('S0E')) } : item;
}

export async function registerApiRoutes(app: FastifyInstance, port: number): Promise<void> {
  // 健康检查（供 Docker HEALTHCHECK / 反向代理探活，无需鉴权）
  app.get('/api/health', async () => ({ ok: true }));

  // 鉴权接口（公开，附带站点名称供登录页与浏览器标题使用）
  app.get('/api/auth/status', async req => ({
    passwordEnabled: isPasswordEnabled(),
    authenticated: isAuthenticated(req),
    siteName: store.getSiteName(),
  }));

  app.post('/api/auth/login', async (req, reply) => {
    if (!isPasswordEnabled()) {
      return { ok: true };
    }
    const rate = checkLoginRateLimit(req);
    if (!rate.allowed) {
      if (rate.retryAfterSec) {
        reply.header('Retry-After', String(rate.retryAfterSec));
      }
      reply.code(429).send({
        error: `密码尝试次数过多，请 ${Math.ceil((rate.retryAfterSec ?? 60) / 60)} 分钟后再试`,
      });
      return;
    }
    const body = (req.body ?? {}) as { password?: string };
    if (!verifyPassword(body.password)) {
      const fail = recordLoginFailure(req);
      if (fail.locked && fail.retryAfterSec) {
        reply.header('Retry-After', String(fail.retryAfterSec));
        reply.code(429).send({
          error: `密码连续错误次数过多，请 ${Math.ceil(fail.retryAfterSec / 60)} 分钟后再试`,
        });
        return;
      }
      reply.code(401).send({ error: '密码错误' });
      return;
    }
    clearLoginFailures(req);
    setAuthCookie(reply, req);
    return { ok: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    clearAuthCookie(reply, req);
    return { ok: true };
  });

  // 保护其余 /api/* 路由（视频流与转码切片已禁用；图片/表情/字幕代理须登录鉴权或持有效签名，防公网盗刷 VPS 流量）
  app.addHook('preHandler', async (req, reply) => {
    if (!req.url.startsWith('/api/')) return;
    const urlPath = req.url.split('?')[0];
    const isTranscodeAsset =
      (req.method === 'GET' || req.method === 'HEAD') &&
      /^\/api\/transcode\/[^/]+\/[^/]+$/.test(urlPath);
    if (
      urlPath === '/api/health' ||
      urlPath.startsWith('/api/auth/') ||
      urlPath.startsWith('/api/proxy/stream/') ||
      urlPath.startsWith('/api/proxy/live/') ||
      urlPath.startsWith('/api/proxy/subtitle/') ||
      urlPath === '/api/fonts/cjk' ||
      isTranscodeAsset
    ) {
      return;
    }
    if (urlPath === '/api/subtitles/download') {
      const q = (req.query ?? {}) as { url?: string; exp?: string; sig?: string };
      if (isAuthenticated(req) || verifyResourceToken('subtitle', (q.url || '').trim(), q.exp, q.sig)) {
        return;
      }
      reply.code(401).send({ error: '请先登录' });
      return;
    }
    if (!isAuthenticated(req)) {
      reply.code(401).send({ error: '请先登录' });
    }
  });

  // 系统信息（已禁止服务端 FFmpeg 转码/代理，不再启动 ffmpeg 探测）
  app.get('/api/system/info', async () => {
    return {
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      ffmpeg: false,
      videoToolbox: false,
      serverMediaDisabled: true,
      passwordEnabled: isPasswordEnabled(),
      catNodeRunning: catNodeRuntime.isRunning,
      catNodePort: catNodeRuntime.port,
      lanUrls: getLanAddresses(port),
    };
  });

  // 站点品牌名称设置
  app.post('/api/site/branding', async req => {
    const body = (req.body ?? {}) as { siteName?: string };
    return { siteName: store.setSiteName(String(body.siteName ?? '')) };
  });

  // 轻量配置摘要（供首页、导航栏、详情页免拉 3000+ 站点列表）
  app.get('/api/config/summary', async () => configService.getSummary());

  // 配置管理
  app.get('/api/config', async () => ({
    ...configService.getSnapshot(),
    apiHistory: store.getState().apiHistory,
  }));

  app.post('/api/config/load', async (req, reply) => {
    const body = (req.body ?? {}) as { url?: string; mode?: 'replace' | 'merge' };
    if (!body.url?.trim()) {
      reply.code(400).send({ error: '请提供配置源 URL' });
      return;
    }
    try {
      spiderService.resetCache();
      const mode = body.mode === 'merge' ? 'merge' : 'replace';
      const snapshot = await configService.loadConfig(body.url, mode);
      return {
        ...snapshot,
        apiHistory: store.getState().apiHistory,
      };
    } catch (err) {
      reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // 多源订阅聚合池：支持批量粘贴链接（自动提取每行 URL 及名称）、解码、统一转化与去重
  app.post('/api/config/subscriptions', async (req, reply) => {
    const body = (req.body ?? {}) as {
      entries?: Array<{ url: string; name?: string }>;
      urlsText?: string;
    };
    const entries: Array<{ url: string; name?: string }> = [];
    if (Array.isArray(body.entries)) {
      for (const e of body.entries) {
        if (e && typeof e.url === 'string' && e.url.trim()) {
          entries.push({ url: e.url.trim(), name: typeof e.name === 'string' ? e.name.trim() : undefined });
        }
      }
    }
    if (typeof body.urlsText === 'string' && body.urlsText.trim()) {
      for (const rawLine of body.urlsText.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#') || line.startsWith('//')) continue;
        const match = line.match(/https?:\/\/[^\s"'<>]+/i);
        if (!match) continue;
        const url = match[0].trim();
        const prefix = line
          .slice(0, match.index ?? 0)
          .replace(/[:：\-|｜]+$/g, '')
          .trim();
        entries.push({ url, name: prefix || undefined });
      }
    }
    if (entries.length === 0) {
      reply.code(400).send({ error: '未解析到有效的配置源 URL（请粘贴以 http:// 或 https:// 开头的链接）' });
      return;
    }
    try {
      spiderService.resetCache();
      const { results, snapshot } = await configService.addSubscriptions(entries);
      return {
        results,
        config: {
          ...snapshot,
          apiHistory: store.getState().apiHistory,
        },
      };
    } catch (err) {
      reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/config/subscriptions/:id/toggle', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { enabled?: boolean };
    try {
      spiderService.resetCache();
      const snapshot = await configService.toggleSubscription(id, Boolean(body.enabled));
      return {
        ...snapshot,
        apiHistory: store.getState().apiHistory,
      };
    } catch (err) {
      reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/config/subscriptions/:id/sync', async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      spiderService.resetCache();
      const snapshot = await configService.syncSubscription(id);
      return {
        ...snapshot,
        apiHistory: store.getState().apiHistory,
      };
    } catch (err) {
      reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/config/subscriptions/sync-all', async (_req, reply) => {
    try {
      spiderService.resetCache();
      const { results, snapshot } = await configService.syncAllSubscriptions();
      return {
        results,
        config: {
          ...snapshot,
          apiHistory: store.getState().apiHistory,
        },
      };
    } catch (err) {
      reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/config/subscriptions/:id', async req => {
    const { id } = req.params as { id: string };
    spiderService.resetCache();
    const snapshot = configService.removeSubscription(id);
    return {
      ...snapshot,
      apiHistory: store.getState().apiHistory,
    };
  });

  app.get('/api/config/unified/export', async (_req, reply) => {
    const payload = configService.exportUnifiedFormat();
    const dateStr = new Date().toISOString().slice(0, 10);
    reply.header('Content-Type', 'application/json; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="tvbox-unified-sources-${dateStr}.json"`);
    return payload;
  });

  // Android JAR Bridge（本机无头 ARM64 模拟器按需托管 / 外部局域网设备）
  app.get('/api/jar-bridge/status', async () => jarBridgeService.getStatus(true));

  app.post('/api/jar-bridge/settings', async req => {
    const body = (req.body ?? {}) as Partial<JarBridgeSettings>;
    jarBridgeService.updateSettings(body);
    return jarBridgeService.getStatus(true);
  });

  app.post('/api/jar-bridge/start', async (_req, reply) => {
    try {
      return await jarBridgeService.start();
    } catch (err) {
      reply.code(500).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/jar-bridge/stop', async () => jarBridgeService.stop());

  app.post('/api/jar-bridge/sync-pan-cookies', async () => jarBridgeService.syncPanCookies());

  app.post('/api/config/site', async req => {
    const body = (req.body ?? {}) as { siteKey?: string | null };
    return configService.setCurrentSiteKey(body.siteKey ?? null);
  });

  app.delete('/api/config/history', async req => {
    const query = req.query as { url?: string; all?: string };
    if (query.all === '1' || query.all === 'true') {
      store.clearApiHistory();
    } else if (query.url) {
      store.removeApiHistory(query.url);
    }
    return { apiHistory: store.getState().apiHistory };
  });

  // 豆瓣热门
  app.get('/api/douban/categories', async () => ({
    categories: getDoubanCategories().map(({ id, name }) => ({ id, name })),
  }));

  // 短剧预聚合与分页
  app.get('/api/shorts/overview', async (req, reply) => {
    const query = req.query as { refresh?: string };
    try {
      const force = query.refresh === '1' || query.refresh === 'true';
      return await getShortsOverview(force);
    } catch (err) {
      reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/shorts/list', async (req, reply) => {
    const query = req.query as { siteKey?: string; typeId?: string; page?: string };
    if (!query.siteKey || !query.typeId) {
      reply.code(400).send({ error: '缺少 siteKey 或 typeId' });
      return;
    }
    try {
      const page = Math.max(1, Number.parseInt(query.page || '1', 10) || 1);
      return await getShortsList(query.siteKey, query.typeId, page);
    } catch (err) {
      reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/douban/list', async (req, reply) => {
    const query = req.query as { category?: string; page?: string };
    try {
      const items = await fetchDoubanCategory(query.category || 'hot', Number(query.page || 1));
      return { items };
    } catch (err) {
      reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/douban/filter', async (req, reply) => {
    const query = req.query as {
      form?: string;
      genres?: string;
      region?: string;
      year?: string;
      minRating?: string;
      sortBy?: string;
      page?: string;
    };
    try {
      const genres = query.genres
        ? query.genres
            .split(',')
            .map(s => s.trim())
            .filter(Boolean)
        : [];
      const minRating = query.minRating ? Number.parseFloat(query.minRating) : 0;
      const page = Math.max(1, Number.parseInt(query.page || '1', 10) || 1);
      return await fetchDoubanFilter({
        form: query.form || '',
        genres,
        region: query.region || '',
        year: query.year || '',
        minRating: Number.isFinite(minRating) ? minRating : 0,
        sortBy: (query.sortBy || 'U') as DoubanSortBy,
        page,
      });
    } catch (err) {
      reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Spider 接口
  app.get('/api/spider/home', async (req, reply) => {
    const query = req.query as { siteKey?: string };
    if (!query.siteKey) {
      reply.code(400).send({ error: '缺少 siteKey' });
      return;
    }
    try {
      return await spiderService.home(query.siteKey, true);
    } catch (err) {
      reply.code(500).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/spider/category', async (req, reply) => {
    const query = req.query as { siteKey?: string; tid?: string; page?: string; extend?: string };
    if (!query.siteKey || !query.tid) {
      reply.code(400).send({ error: '缺少 siteKey 或 tid' });
      return;
    }
    let extend: Record<string, string> = {};
    if (query.extend) {
      try {
        extend = JSON.parse(query.extend) as Record<string, string>;
      } catch {
        // ignore invalid extend
      }
    }
    try {
      return await spiderService.category(
        query.siteKey,
        query.tid,
        Math.max(1, Number(query.page || 1)),
        Object.keys(extend).length > 0,
        extend,
      );
    } catch (err) {
      reply.code(500).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/spider/detail', async (req, reply) => {
    const query = req.query as {
      siteKey?: string;
      id?: string;
      tmdbType?: string;
      tmdbId?: string;
      season?: string;
    };
    if (!query.siteKey || !query.id) {
      reply.code(400).send({ error: '缺少 siteKey 或 id' });
      return;
    }
    const parsedTmdbId = query.tmdbId ? Number.parseInt(query.tmdbId, 10) : NaN;
    const parsedSeason = query.season ? Number.parseInt(query.season, 10) : NaN;
    const cacheHint =
      (query.tmdbType === 'movie' || query.tmdbType === 'tv') && Number.isFinite(parsedTmdbId)
        ? {
            tmdbType: query.tmdbType as TMDBMediaType,
            tmdbId: parsedTmdbId,
            season: Number.isFinite(parsedSeason) ? parsedSeason : undefined,
          }
        : undefined;

    const buildDetailPayload = (
      info: Awaited<ReturnType<typeof spiderService.detail>>,
      extra?: { fromCache?: boolean; cacheDate?: number; liveError?: string },
    ) => {
      const favorite = store.findFavorite(query.siteKey!, query.id!) ?? null;
      return {
        info,
        favorited: Boolean(favorite),
        favorite,
        history: store.getWatchHistoryItem(query.siteKey!, query.id!) ?? null,
        ...extra,
      };
    };

    try {
      const info = await spiderService.detail(query.siteKey, query.id);
      if (!info.sources || info.sources.length === 0) {
        const cached = sourceStore.findCachedVod(query.siteKey, query.id, cacheHint);
        if (cached) {
          console.warn(
            `[spider] 实时详情无可用线路 (${query.siteKey}/${query.id})，已回退使用缓存线路`,
          );
          return buildDetailPayload(cached.vodInfo, {
            fromCache: true,
            cacheDate: cached.cacheDate,
            liveError: '当前站点实时详情未返回可播线路',
          });
        }
      }
      return buildDetailPayload(info);
    } catch (err) {
      const liveError = err instanceof Error ? err.message : String(err);
      const cached = sourceStore.findCachedVod(query.siteKey, query.id, cacheHint);
      if (cached) {
        console.warn(
          `[spider] 实时详情获取失败 (${query.siteKey}/${query.id}): ${liveError}，已回退使用缓存线路`,
        );
        return buildDetailPayload(cached.vodInfo, {
          fromCache: true,
          cacheDate: cached.cacheDate,
          liveError,
        });
      }
      reply.code(500).send({ error: liveError });
    }
  });

  app.get('/api/spider/search', async (req, reply) => {
    const query = req.query as { keyword?: string; siteKey?: string; page?: string };
    const keyword = (query.keyword || '').trim();
    if (!keyword) {
      reply.code(400).send({ error: '请输入搜索关键词' });
      return;
    }
    store.addSearchHistory(keyword);

    try {
      if (query.siteKey) {
        const items = await spiderService.search(query.siteKey, keyword, false, Number(query.page || 1));
        const site = configService.getSite(query.siteKey);
        return {
          groups: items.length > 0 ? [{ siteKey: query.siteKey, siteName: site?.name ?? query.siteKey, items }] : [],
        };
      }
      const groups = await spiderService.aggregateSearch(keyword);
      return { groups };
    } catch (err) {
      reply.code(500).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/search/history', async () => ({
    items: store.getState().searchHistory,
  }));

  app.delete('/api/search/history', async () => {
    store.clearSearchHistory();
    return { items: [] };
  });

  // SSE 流式并发搜索站点，支持分层精选（curated / rest / full）与分池并发调度
  app.get('/api/spider/search/stream', async (req, reply) => {
    const query = req.query as { keyword?: string; onlyJar?: string; tier?: string };
    const keyword = (query.keyword || '').trim();
    const onlyJar = query.onlyJar === '1' || query.onlyJar === 'true';
    const requestedTier: SearchTier | undefined =
      query.tier === 'curated' || query.tier === 'rest' || query.tier === 'full'
        ? query.tier
        : undefined;
    if (!keyword) {
      reply.code(400).send({ error: '请输入搜索关键词' });
      return;
    }
    if (!onlyJar && requestedTier !== 'rest') {
      store.addSearchHistory(keyword);
    }

    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    let closed = false;
    req.raw.on('close', () => {
      closed = true;
    });

    const sendEvent = (payload: Record<string, unknown>) => {
      if (closed || raw.writableEnded) return;
      raw.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    const allSites = onlyJar ? spiderService.getJarSearchableSites() : spiderService.getSearchableSites();
    const selection = onlyJar
      ? siteHealthService.selectSearchSites(allSites, { tier: 'full', includeCooldown: true })
      : siteHealthService.selectSearchSites(allSites, { tier: requestedTier });

    const sites = selection.sites;
    const total = sites.length;
    sendEvent({
      type: 'start',
      total,
      tier: selection.effectiveTier,
      totalEligible: selection.totalEligible,
      remainingCount: selection.remainingCount,
      skippedCooldownCount: selection.skippedCooldownCount,
    });

    if (total === 0) {
      sendEvent({
        type: 'done',
        finished: 0,
        total: 0,
        tier: selection.effectiveTier,
        totalEligible: selection.totalEligible,
        remainingCount: selection.remainingCount,
        skippedCooldownCount: selection.skippedCooldownCount,
      });
      raw.end();
      return;
    }

    let finished = 0;
    await runSitePoolSearch({
      sites,
      keyword,
      isCancelled: () => closed,
      onSiteDone: ({ site, items, error }) => {
        if (closed) return;
        finished += 1;
        sendEvent({
          type: 'site',
          finished,
          total,
          siteKey: site.key,
          siteName: site.name,
          items,
          error,
        });
      },
    });

    sendEvent({
      type: 'done',
      finished,
      total,
      tier: selection.effectiveTier,
      totalEligible: selection.totalEligible,
      remainingCount: selection.remainingCount,
      skippedCooldownCount: selection.skippedCooldownCount,
    });
    if (!raw.writableEnded) {
      raw.end();
    }
  });

  // 批量并发拉取候选站点详情（供 TMDB 详情页 SourceFinder 使用）
  app.post('/api/spider/details/batch', async req => {
    const body = (req.body ?? {}) as {
      targets?: Array<{ siteKey: string; vodId: string }>;
    };
    const targets = Array.isArray(body.targets) ? body.targets.slice(0, 30) : [];
    const results: Array<{ siteKey: string; siteName: string; vodId: string; info: Awaited<ReturnType<typeof spiderService.detail>> }> = [];

    let cursor = 0;
    const concurrency = Math.min(4, Math.max(1, targets.length));

    const worker = async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= targets.length) return;
        const target = targets[idx];
        if (!target?.siteKey || !target?.vodId) continue;
        try {
          const info = await Promise.race([
            spiderService.detail(target.siteKey, target.vodId),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 10_000)),
          ]);
          if (info.sources.length > 0) {
            const site = configService.getSite(target.siteKey);
            const fallbackName =
              target.siteKey === BUILTIN_PANSOU_SITE_KEY
                ? BUILTIN_PANSOU_SITE_NAME
                : target.siteKey;
            results.push({
              siteKey: target.siteKey,
              siteName: site?.name ?? fallbackName,
              vodId: target.vodId,
              info,
            });
          }
        } catch {
          // 单站失败跳过
        }
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    return { results };
  });

  // 二次解析接口（parse === 1）的短 TTL 缓存，避免重复解析和预热浪费
  const parsedUrlCache = new Map<
    string,
    { url: string; header?: Record<string, string>; parseName?: string; expiresAt: number }
  >();
  const PARSED_URL_CACHE_TTL_MS = 5 * 60_000;

  const resolvePlayCore = async (params: {
    siteKey: string;
    flag?: string;
    id: string;
    parseName?: string;
    forceRefresh?: boolean;
  }) => {
    const content = await spiderService.play(params.siteKey, params.flag ?? '', params.id, {
      forceRefresh: Boolean(params.forceRefresh),
    });
    if (!content.url) {
      return { content, finalUrl: '', finalHeaders: content.header, usedParseName: undefined };
    }

    let finalUrl = content.url;
    let finalHeaders = content.header;
    let usedParseName: string | undefined;

    if (content.parse === 1 || params.parseName) {
      const parseCacheKey = `${params.parseName || ''}\u0000${params.flag || content.flag || ''}\u0000${content.url}`;
      const cachedParsed = !params.forceRefresh ? parsedUrlCache.get(parseCacheKey) : undefined;
      if (cachedParsed && cachedParsed.expiresAt > Date.now()) {
        finalUrl = cachedParsed.url;
        finalHeaders = { ...(finalHeaders ?? {}), ...(cachedParsed.header ?? {}) };
        usedParseName = cachedParsed.parseName;
      } else {
        try {
          const parsed = await parserService.resolveWithParses(content.url, {
            flag: params.flag || content.flag,
            parseName: params.parseName,
            sitePlayUrl: content.playUrl,
          });
          if (parsed?.url) {
            finalUrl = parsed.url;
            finalHeaders = { ...(finalHeaders ?? {}), ...(parsed.header ?? {}) };
            usedParseName = parsed.parseName;
            if (parsedUrlCache.size >= 200) {
              const oldest = parsedUrlCache.keys().next().value;
              if (oldest) parsedUrlCache.delete(oldest);
            }
            parsedUrlCache.set(parseCacheKey, {
              url: parsed.url,
              header: parsed.header,
              parseName: parsed.parseName,
              expiresAt: Date.now() + PARSED_URL_CACHE_TTL_MS,
            });
          }
        } catch (err) {
          if (params.parseName) {
            throw err;
          }
        }
      }
    }

    return { content, finalUrl, finalHeaders, usedParseName };
  };

  // 解析播放地址并签发代理会话
  app.post('/api/spider/play', async (req, reply) => {
    const body = (req.body ?? {}) as {
      siteKey?: string;
      flag?: string;
      id?: string;
      probe?: boolean;
      parseName?: string;
      forceRefresh?: boolean;
    };
    if (!body.siteKey || !body.id) {
      reply.code(400).send({ error: '缺少 siteKey 或播放 id' });
      return;
    }
    try {
      const availableParses = parserService.getJsonParses().map(p => p.name);
      let resolved: Awaited<ReturnType<typeof resolvePlayCore>>;
      try {
        resolved = await resolvePlayCore({
          siteKey: body.siteKey,
          flag: body.flag,
          id: body.id,
          parseName: body.parseName,
          forceRefresh: Boolean(body.forceRefresh),
        });
      } catch (err) {
        if (body.parseName) {
          reply.code(502).send({
            error: `解析接口「${body.parseName}」失败：${err instanceof Error ? err.message : String(err)}`,
          });
          return;
        }
        throw err;
      }

      const { content, finalUrl, finalHeaders, usedParseName } = resolved;
      if (!content.url || !finalUrl) {
        reply.code(404).send({ error: content.message || '该剧集未能解析出有效播放地址' });
        return;
      }

      const session = proxyService.createSession({
        url: finalUrl,
        headers: finalHeaders,
        format: content.format,
        subs: content.subs,
      });

      const subs = content.subs.map((s, idx) => ({
        ...s,
        proxyUrl: `/api/proxy/subtitle/${session.id}/${idx}`,
      }));

      // 纯字符串判断流类型，严禁服务端拉流嗅探或 ffprobe 探测（0 VPS 媒体流量）
      const streamType = proxyService.detectStreamTypeByUrl(finalUrl, content.format);

      const rawHeaders =
        finalHeaders && Object.keys(finalHeaders).length > 0 ? finalHeaders : undefined;

      return {
        sessionId: session.id,
        proxyUrl: '',
        rawUrl: finalUrl,
        rawHeaders,
        hasCustomHeaders: requiresProxyHeaders(finalHeaders),
        streamType,
        parse: content.parse,
        usedParseName,
        availableParses,
        format: content.format,
        danmaku: content.danmaku,
        subs,
        probe: null,
      };
    } catch (err) {
      reply.code(500).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // 静默预解析播放直链（供详情页悬停/打开时提前转存网盘、以及播放页后台预热下一集，命中同一缓存与并发去重）
  app.post('/api/spider/play/prefetch', async req => {
    const body = (req.body ?? {}) as {
      siteKey?: string;
      flag?: string;
      id?: string;
      parseName?: string;
    };
    if (!body.siteKey || !body.id) {
      return { ok: false, origin: '' };
    }
    try {
      const { finalUrl } = await resolvePlayCore({
        siteKey: body.siteKey,
        flag: body.flag,
        id: body.id,
        parseName: body.parseName,
        forceRefresh: false,
      });
      if (!finalUrl) return { ok: false, origin: '' };
      let origin = '';
      try {
        const u = new URL(finalUrl);
        if (u.protocol === 'http:' || u.protocol === 'https:') {
          origin = u.origin;
        }
      } catch {
        // ignore invalid url
      }
      return { ok: true, origin };
    } catch {
      return { ok: false, origin: '' };
    }
  });

  // 批量 256KB 真实清晰度与可用性探测（覆盖所有非网盘线路，包括需 play() 解析的 token 线路和 MP4/HLS 直链）
  const routeProbeCache = new Map<string, { result: ServerHlsProbeResult; expiresAt: number }>();
  const routeProbeInFlight = new Map<string, Promise<ServerHlsProbeResult>>();

  app.post('/api/spider/probe-routes', async req => {
    const body = (req.body ?? {}) as {
      targets?: Array<{
        siteKey: string;
        siteName?: string;
        routes: Array<{ flag: string; url: string }>;
      }>;
    };
    const rawTargets = Array.isArray(body.targets) ? body.targets.slice(0, 16) : [];
    const flatTasks: Array<{ siteKey: string; siteName: string; flag: string; url: string }> = [];
    const seen = new Set<string>();
    for (const t of rawTargets) {
      if (!t?.siteKey || !Array.isArray(t.routes)) continue;
      const siteName = t.siteName || configService.getSite(t.siteKey)?.name || t.siteKey;
      for (const r of t.routes.slice(0, 12)) {
        const flag = String(r?.flag ?? '').trim();
        const url = String(r?.url ?? '').trim();
        if (!url) continue;
        const dedup = `${t.siteKey}\u0000${flag}\u0000${url}`;
        if (seen.has(dedup)) continue;
        seen.add(dedup);
        flatTasks.push({ siteKey: t.siteKey, siteName, flag, url });
        if (flatTasks.length >= 48) break;
      }
      if (flatTasks.length >= 48) break;
    }

    const probeOneRoute = async (task: {
      siteKey: string;
      siteName: string;
      flag: string;
      url: string;
    }): Promise<ServerHlsProbeResult> => {
      const cacheKey = `${task.siteKey}\u0000${task.flag}\u0000${task.url}`;
      const now = Date.now();
      const cached = routeProbeCache.get(cacheKey);
      if (cached && cached.expiresAt > now) {
        return cached.result;
      }
      const pending = routeProbeInFlight.get(cacheKey);
      if (pending) return pending;

      const work = (async (): Promise<ServerHlsProbeResult> => {
        try {
          let mediaUrl = task.url;
          let headers: Record<string, string> | undefined;

          // 非直链（例如 APP 源的 base64 令牌或网页地址）先通过 resolvePlayCore 解析出真实 CDN 流地址
          if (!isDirectMediaStreamUrl(task.url)) {
            const resolved = await resolvePlayCore({
              siteKey: task.siteKey,
              flag: task.flag,
              id: task.url,
              forceRefresh: false,
            });
            if (!resolved.finalUrl || !/^https?:\/\//i.test(resolved.finalUrl)) {
              const fail: ServerHlsProbeResult = {
                url: task.url,
                ok: false,
                dead: true,
                error: '解析无有效播放地址',
                latencyMs: -1,
                width: 0,
                height: 0,
                tier: 20,
                label: null,
                probedAt: Date.now(),
              };
              routeProbeCache.set(cacheKey, { result: fail, expiresAt: Date.now() + 5 * 60_000 });
              return fail;
            }
            mediaUrl = resolved.finalUrl;
            headers = resolved.finalHeaders;
          }

          const probe = await probeMediaStreamOnServer(mediaUrl, {
            headers,
            timeoutMs: 5_500,
            sourceUrl: task.url,
          });
          const ttl = probe.ok ? 15 * 60_000 : probe.dead ? 8 * 60_000 : 90_000;
          if (routeProbeCache.size >= 1000) {
            const oldest = routeProbeCache.keys().next().value;
            if (oldest) routeProbeCache.delete(oldest);
          }
          routeProbeCache.set(cacheKey, { result: probe, expiresAt: Date.now() + ttl });
          return probe;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const fail: ServerHlsProbeResult = {
            url: task.url,
            ok: false,
            dead: /404|无有效|解析失败|空/.test(msg),
            error: msg.slice(0, 120),
            latencyMs: -1,
            width: 0,
            height: 0,
            tier: 20,
            label: null,
            probedAt: Date.now(),
          };
          routeProbeCache.set(cacheKey, { result: fail, expiresAt: Date.now() + 90_000 });
          return fail;
        }
      })().finally(() => {
        if (routeProbeInFlight.get(cacheKey) === work) {
          routeProbeInFlight.delete(cacheKey);
        }
      });

      routeProbeInFlight.set(cacheKey, work);
      return work;
    };

    const results: Array<{ siteKey: string; flag: string; url: string; probe: ServerHlsProbeResult }> = [];
    let cursor = 0;
    const concurrency = Math.min(6, Math.max(1, flatTasks.length));
    const runWorker = async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= flatTasks.length) return;
        const task = flatTasks[idx];
        const probe = await probeOneRoute(task);
        results.push({ siteKey: task.siteKey, flag: task.flag, url: task.url, probe });
      }
    };
    await Promise.all(Array.from({ length: concurrency }, () => runWorker()));

    // 播放/选源阶段的 256K 测速仅用于当前片源筛选排序，严禁回写修改站点健康度
    return { results };
  });

  // 已禁止服务端 ffprobe 探测以节省 VPS 流量
  app.get('/api/play/:sessionId/probe', async (_req, reply) => {
    reply.code(403).send({
      error: '已禁止服务端媒体探测以节省 VPS 流量，媒体信息由前端播放器直接读取',
    });
  });

  // 已禁止服务端 FFmpeg 转封装 / 转码以节省 VPS 流量
  app.post('/api/play/:sessionId/transcode', async (_req, reply) => {
    reply.code(403).send({
      error: '已禁止服务端转封装/转码以节省 VPS 流量，请使用前端直连播放',
    });
  });

  app.delete('/api/transcode/:jobId', async req => {
    const { jobId } = req.params as { jobId: string };
    transcodeService.stopJob(jobId);
    return { ok: true };
  });

  // 供前端 pagehide 时通过 navigator.sendBeacon 立即释放 FFmpeg 任务
  app.post('/api/transcode/:jobId/stop', async req => {
    const { jobId } = req.params as { jobId: string };
    transcodeService.stopJob(jobId);
    return { ok: true };
  });

  // 可选 CJK 回退字体（供 jassub 渲染无内嵌字体的中文 ASS 字幕）
  app.route({
    method: ['GET', 'HEAD'],
    url: '/api/fonts/cjk',
    handler: async (req, reply) => {
      const MAX_FONT_BYTES = 12 * 1024 * 1024;
      const candidates = [
        path.join(store.dataDir, 'fonts', 'cjk.woff2'),
        path.join(store.dataDir, 'fonts', 'cjk.ttf'),
        path.join(store.dataDir, 'fonts', 'cjk.otf'),
        '/usr/share/fonts/truetype/wqy/wqy-microhei.ttc',
        '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc',
        '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
      ];
      for (const fontPath of candidates) {
        try {
          const stat = fs.statSync(fontPath);
          if (!stat.isFile() || stat.size === 0 || stat.size > MAX_FONT_BYTES) continue;
          const ct = fontPath.endsWith('.woff2')
            ? 'font/woff2'
            : fontPath.endsWith('.otf')
              ? 'font/otf'
              : 'font/ttf';
          reply
            .header('Content-Type', ct)
            .header('Content-Length', String(stat.size))
            .header('Cache-Control', 'public, max-age=604800');
          if (req.method === 'HEAD') {
            return reply.send();
          }
          return reply.send(fs.createReadStream(fontPath));
        } catch {
          // try next
        }
      }
      reply.code(404).send();
    },
  });

  // 已禁止服务端转码切片分发以节省 VPS 流量
  app.get('/api/transcode/:jobId/:filename', async (_req, reply) => {
    reply.code(403).send({ error: '已禁止服务端转码切片以节省 VPS 流量' });
  });

  // 已禁止服务端视频流代理以节省 VPS 流量（仅保留字幕文本与封面图代理）
  app.route({
    method: ['GET', 'HEAD'],
    url: '/api/proxy/stream/:sessionId',
    handler: async (_req, reply) => {
      reply.code(403).send({
        error: '已禁止服务端视频流代理以节省 VPS 流量，请使用浏览器直连或直连扩展播放',
      });
    },
  });

  app.get('/api/proxy/subtitle/:sessionId/:index', (req, reply) =>
    proxyService.proxySubtitle(
      req as FastifyRequest<{ Params: { sessionId: string; index: string } }>,
      reply as FastifyReply,
    ),
  );

  app.get('/api/proxy/image', (req, reply) =>
    proxyService.proxyImage(
      req as FastifyRequest<{ Querystring: { url?: string } }>,
      reply as FastifyReply,
    ),
  );

  // 观看历史
  app.get('/api/history', async () => ({
    items: store.getWatchHistory().map(withHistoryTitle),
  }));

  app.post('/api/history', async (req, reply) => {
    const body = (req.body ?? {}) as {
      siteKey?: string;
      siteName?: string;
      vodId?: string;
      vodName?: string;
      vodPic?: string;
      sourceIndex?: number;
      episodeIndex?: number;
      playFlag?: string;
      episodeName?: string;
      episodeTitle?: string;
      progress?: number;
      duration?: number;
      tmdbType?: TMDBMediaType;
      tmdbId?: number;
      tmdbSeason?: number;
    };
    if (!body.siteKey || !body.vodId || !body.vodName) {
      reply.code(400).send({ error: '缺少历史记录必填字段' });
      return;
    }
    const tmdbType = body.tmdbType === 'movie' || body.tmdbType === 'tv' ? body.tmdbType : undefined;
    const tmdbId = Number.isFinite(body.tmdbId) ? Number(body.tmdbId) : undefined;
    const tmdbSeason = Number.isFinite(body.tmdbSeason) ? Number(body.tmdbSeason) : undefined;
    const item = store.upsertWatchHistory({
      siteKey: body.siteKey,
      siteName: body.siteName,
      vodId: body.vodId,
      vodName: body.vodName,
      vodPic: body.vodPic,
      sourceIndex: Number(body.sourceIndex ?? 0),
      episodeIndex: Number(body.episodeIndex ?? 0),
      playFlag: body.playFlag,
      episodeName: body.episodeName,
      episodeTitle: typeof body.episodeTitle === 'string' ? body.episodeTitle : undefined,
      progress: Number(body.progress ?? 0),
      duration: Number(body.duration ?? 0),
      ...(tmdbType && tmdbId ? { tmdbType, tmdbId, tmdbSeason } : {}),
    });
    return { item };
  });

  app.delete('/api/history/:id', async req => {
    const { id } = req.params as { id: string };
    store.deleteWatchHistory(decodeURIComponent(id));
    return { ok: true };
  });

  app.delete('/api/history', async () => {
    store.clearWatchHistory();
    return { ok: true };
  });

  // 收藏 / 观影清单（想看 / 正在追 / 已看）
  app.get('/api/favorites', async req => {
    const query = req.query as { status?: string; mediaType?: string };
    const status: WatchStatus | undefined =
      query.status === 'want' || query.status === 'watching' || query.status === 'watched'
        ? query.status
        : undefined;
    const mediaType: TMDBMediaType | undefined =
      query.mediaType === 'movie' || query.mediaType === 'tv' ? query.mediaType : undefined;
    return {
      items: store.getFavorites({ status, mediaType }),
      counts: store.getFavoriteCounts(),
    };
  });

  app.post('/api/favorites', async (req, reply) => {
    const body = (req.body ?? {}) as {
      siteKey?: string;
      siteName?: string;
      vodId?: string;
      vodName?: string;
      vodPic?: string;
      vodRemarks?: string;
      status?: WatchStatus;
      personalRating?: number | null;
      note?: string | null;
      mediaType?: TMDBMediaType;
      totalEpisodes?: number | null;
      tmdbType?: TMDBMediaType;
      tmdbId?: number;
      tmdbSeason?: number;
    };
    if (!body.siteKey || !body.vodId || !body.vodName) {
      reply.code(400).send({ error: '缺少片单必填字段' });
      return;
    }
    const status: WatchStatus | undefined =
      body.status === 'want' || body.status === 'watching' || body.status === 'watched'
        ? body.status
        : undefined;
    const tmdbType = body.tmdbType === 'movie' || body.tmdbType === 'tv' ? body.tmdbType : undefined;
    const mediaType =
      body.mediaType === 'movie' || body.mediaType === 'tv' ? body.mediaType : tmdbType;
    const tmdbId = Number.isFinite(body.tmdbId) ? Number(body.tmdbId) : undefined;
    const tmdbSeason = Number.isFinite(body.tmdbSeason) ? Number(body.tmdbSeason) : undefined;
    const item = store.upsertFavorite({
      siteKey: body.siteKey,
      siteName: body.siteName,
      vodId: body.vodId,
      vodName: body.vodName,
      vodPic: body.vodPic,
      vodRemarks: body.vodRemarks,
      status,
      personalRating: body.personalRating,
      note: body.note,
      mediaType,
      totalEpisodes: body.totalEpisodes,
      ...(tmdbType && tmdbId ? { tmdbType, tmdbId, tmdbSeason } : {}),
    });
    return { item, counts: store.getFavoriteCounts() };
  });

  app.patch('/api/favorites/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as {
      status?: WatchStatus;
      personalRating?: number | null;
      note?: string | null;
      totalEpisodes?: number | null;
      tmdbSeason?: number;
    };
    const status: WatchStatus | undefined =
      body.status === 'want' || body.status === 'watching' || body.status === 'watched'
        ? body.status
        : undefined;
    const updated = store.updateFavorite(decodeURIComponent(id), {
      status,
      personalRating: body.personalRating,
      note: body.note,
      totalEpisodes: body.totalEpisodes,
      tmdbSeason: Number.isFinite(body.tmdbSeason) ? Number(body.tmdbSeason) : undefined,
    });
    if (!updated) {
      reply.code(404).send({ error: '片单条目不存在' });
      return;
    }
    return { item: updated, counts: store.getFavoriteCounts() };
  });

  app.post('/api/favorites/toggle', async (req, reply) => {
    const body = (req.body ?? {}) as {
      siteKey?: string;
      siteName?: string;
      vodId?: string;
      vodName?: string;
      vodPic?: string;
      vodRemarks?: string;
      status?: WatchStatus;
      mediaType?: TMDBMediaType;
      totalEpisodes?: number;
      tmdbType?: TMDBMediaType;
      tmdbId?: number;
      tmdbSeason?: number;
    };
    if (!body.siteKey || !body.vodId || !body.vodName) {
      reply.code(400).send({ error: '缺少收藏必填字段' });
      return;
    }
    const status: WatchStatus | undefined =
      body.status === 'want' || body.status === 'watching' || body.status === 'watched'
        ? body.status
        : undefined;
    const tmdbType = body.tmdbType === 'movie' || body.tmdbType === 'tv' ? body.tmdbType : undefined;
    const mediaType =
      body.mediaType === 'movie' || body.mediaType === 'tv' ? body.mediaType : tmdbType;
    const tmdbId = Number.isFinite(body.tmdbId) ? Number(body.tmdbId) : undefined;
    const tmdbSeason = Number.isFinite(body.tmdbSeason) ? Number(body.tmdbSeason) : undefined;
    return store.toggleFavorite({
      siteKey: body.siteKey,
      siteName: body.siteName,
      vodId: body.vodId,
      vodName: body.vodName,
      vodPic: body.vodPic,
      vodRemarks: body.vodRemarks,
      status,
      mediaType,
      totalEpisodes: Number.isFinite(body.totalEpisodes) ? Number(body.totalEpisodes) : undefined,
      ...(tmdbType && tmdbId ? { tmdbType, tmdbId, tmdbSeason } : {}),
    });
  });

  app.delete('/api/favorites/:id', async req => {
    const { id } = req.params as { id: string };
    store.removeFavorite(decodeURIComponent(id));
    return { ok: true, counts: store.getFavoriteCounts() };
  });

  // 观影状态联动设置
  app.get('/api/watchlist/settings', async () => store.getWatchStatusSettings());

  app.post('/api/watchlist/settings', async req => {
    const body = (req.body ?? {}) as Partial<WatchStatusSettings>;
    return store.updateWatchStatusSettings(body);
  });

  // 「正在追」剧集更新检测（基于 TMDB 缓存/接口 + 本地片源缓存统计已播最新集数）
  app.get('/api/watchlist/updates', async () => {
    const watchingTv = store
      .getFavorites({ status: 'watching' })
      .filter(f => (f.tmdbType ?? f.mediaType) === 'tv' && f.tmdbId)
      .slice(0, 20);

    const updates: Record<
      string,
      {
        id: string;
        airedEpisodes: number;
        totalEpisodes: number;
        latestEpisodeName?: string;
        latestAirDate?: string;
      }
    > = {};

    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    let cursor = 0;
    const concurrency = Math.min(4, Math.max(1, watchingTv.length));

    const worker = async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= watchingTv.length) return;
        const fav = watchingTv[idx];
        if (!fav.tmdbId) continue;
        const season = fav.tmdbSeason || 1;
        try {
          const meta = await Promise.race([
            tmdbService.loadById('tv', fav.tmdbId, season),
            new Promise<null>(resolve => setTimeout(() => resolve(null), 4_000)),
          ]);
          if (meta) {
            const eps = meta.episodes ?? [];
            let airedEpisodes = 0;
            let latestEp: (typeof eps)[number] | undefined;
            let hasAnyDate = false;
            for (const ep of eps) {
              if (ep.airDate && /^\d{4}-\d{2}-\d{2}/.test(ep.airDate)) {
                hasAnyDate = true;
                if (ep.airDate.slice(0, 10) <= tomorrow) {
                  airedEpisodes += 1;
                  latestEp = ep;
                }
              }
            }
            if (!hasAnyDate) {
              airedEpisodes = eps.length || meta.episodeCount || 0;
              latestEp = eps[eps.length - 1];
            }
            const totalEpisodes = Math.max(airedEpisodes, meta.episodeCount || eps.length || 0);
            if (airedEpisodes > 0) {
              updates[fav.id] = {
                id: fav.id,
                airedEpisodes,
                totalEpisodes,
                latestEpisodeName: latestEp?.name,
                latestAirDate: latestEp?.airDate,
              };
            }
          }
        } catch {
          // 忽略单个作品拉取异常
        }
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    return { updates };
  });

  // TMDB 刮削设置与元数据接口
  app.get('/api/tmdb/settings', async () => {
    const s = store.getTmdbSettings();
    return {
      enabled: s.enabled,
      apiKey: s.apiKey,
      proxy: s.proxy,
      language: s.language,
      cachedCount: tmdbService.cachedCount(),
      usingBuiltInKey: !s.apiKey,
    };
  });

  app.post('/api/tmdb/settings', async req => {
    const body = (req.body ?? {}) as {
      enabled?: boolean;
      apiKey?: string;
      proxy?: string;
      language?: 'zh-CN' | 'zh-TW' | 'en-US';
    };
    const updated = store.updateTmdbSettings(body);
    return {
      enabled: updated.enabled,
      apiKey: updated.apiKey,
      proxy: updated.proxy,
      language: updated.language,
      cachedCount: tmdbService.cachedCount(),
      usingBuiltInKey: !updated.apiKey,
    };
  });

  app.post('/api/tmdb/test', async (_req, reply) => {
    try {
      return await tmdbService.testConnection();
    } catch (err) {
      reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/tmdb/cache', async () => {
    tmdbService.clearCache();
    ratingsService.clearCache();
    sourceStore.clearAll();
    aiMatcherService.clearCache();
    return { ok: true, cachedCount: 0 };
  });

  // 多平台权威评分（IMDb / 豆瓣 / 烂番茄 + 按题材自动出现 Metacritic / Letterboxd / Bangumi / AniList）
  app.get('/api/ratings', async (req, reply) => {
    const query = req.query as {
      type?: string;
      tmdbId?: string;
      imdbId?: string;
      title?: string;
      originalTitle?: string;
      year?: string;
      genres?: string;
      genreIds?: string;
      originalLanguage?: string;
      force?: string;
    };
    const title = (query.title || '').trim();
    const tmdbId = query.tmdbId ? Number.parseInt(query.tmdbId, 10) : undefined;
    if (!title && !query.imdbId && !Number.isFinite(tmdbId)) {
      reply.code(400).send({ error: '缺少片名或影片标识' });
      return;
    }
    const mediaType: TMDBMediaType | undefined =
      query.type === 'movie' || query.type === 'tv' ? query.type : undefined;
    const genres = query.genres
      ? query.genres
          .split(',')
          .map(s => s.trim())
          .filter(Boolean)
      : [];
    const genreIds = query.genreIds
      ? query.genreIds
          .split(',')
          .map(s => Number.parseInt(s.trim(), 10))
          .filter(n => Number.isFinite(n))
      : [];
    try {
      return await ratingsService.getRatings({
        mediaType,
        tmdbId: Number.isFinite(tmdbId) ? tmdbId : undefined,
        imdbId: query.imdbId?.trim() || undefined,
        title,
        originalTitle: query.originalTitle?.trim() || undefined,
        year: query.year?.trim() || undefined,
        genres,
        genreIds,
        originalLanguage: query.originalLanguage?.trim() || undefined,
        force: query.force === '1' || query.force === 'true',
      });
    } catch (err) {
      reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/ratings/settings', async () => {
    const s = store.getRatingsSettings();
    return {
      ...s,
      cachedCount: ratingsService.cachedCount(),
    };
  });

  app.post('/api/ratings/settings', async req => {
    const body = (req.body ?? {}) as {
      enabled?: boolean;
      omdbApiKey?: string;
      mdblistApiKey?: string;
    };
    const prev = store.getRatingsSettings();
    const updated = store.updateRatingsSettings(body);
    // 若用户更新了 OMDb/MDBList Key，主动清理评分缓存让新数据源生效
    if (prev.omdbApiKey !== updated.omdbApiKey || prev.mdblistApiKey !== updated.mdblistApiKey) {
      ratingsService.clearCache();
    }
    return {
      ...updated,
      cachedCount: ratingsService.cachedCount(),
    };
  });

  app.delete('/api/ratings/cache', async () => {
    ratingsService.clearCache();
    return { ok: true, cachedCount: 0 };
  });

  // TMDB 作品片源缓存（对应 iOS SourceStore）
  app.get('/api/tmdb/sources/cache', async (req, reply) => {
    const query = req.query as { type?: string; id?: string };
    const mediaType: TMDBMediaType | null =
      query.type === 'movie' || query.type === 'tv' ? query.type : null;
    const id = Number.parseInt(query.id || '', 10);
    if (!mediaType || !Number.isFinite(id)) {
      reply.code(400).send({ error: '缺少有效的 type 或 id' });
      return;
    }
    return { entry: sourceStore.get(mediaType, id) };
  });

  app.post('/api/tmdb/sources/cache', async (req, reply) => {
    const body = (req.body ?? {}) as {
      type?: TMDBMediaType;
      id?: number;
      entry?: SourceStoreEntry;
      mergeSeasons?: boolean;
    };
    if ((body.type !== 'movie' && body.type !== 'tv') || !Number.isFinite(body.id) || !body.entry) {
      reply.code(400).send({ error: '参数无效' });
      return;
    }
    const saved = body.mergeSeasons
      ? sourceStore.mergeSave(body.type, body.id!, body.entry)
      : sourceStore.save(body.type, body.id!, body.entry);
    return { entry: saved };
  });

  app.patch('/api/tmdb/sources/cache/selection', async (req, reply) => {
    const body = (req.body ?? {}) as {
      type?: TMDBMediaType;
      id?: number;
      seasonKey?: string;
      selection?: { sourceId: string; flagIdx: number };
    };
    if (
      (body.type !== 'movie' && body.type !== 'tv') ||
      !Number.isFinite(body.id) ||
      !body.seasonKey ||
      !body.selection?.sourceId
    ) {
      reply.code(400).send({ error: '参数无效' });
      return;
    }
    const saved = sourceStore.updateSelection(body.type, body.id!, body.seasonKey, body.selection);
    return { ok: Boolean(saved) };
  });

  // TMDB 详情页后台片源检索任务（服务端托管：返回、刷新、关页都不会中断，重新进入自动接管进度）
  app.get('/api/tmdb/scan/active', async () => {
    return { jobs: tmdbScanJobService.getActiveJobs() };
  });

  app.get('/api/tmdb/scan/status', async (req, reply) => {
    const query = req.query as { type?: string; id?: string };
    const mediaType: TMDBMediaType | null =
      query.type === 'movie' || query.type === 'tv' ? query.type : null;
    const id = Number.parseInt(query.id || '', 10);
    if (!mediaType || !Number.isFinite(id)) {
      reply.code(400).send({ error: '缺少有效的 type 或 id' });
      return;
    }
    return { job: tmdbScanJobService.getJobSummary(`${mediaType}_${id}`) };
  });

  app.get('/api/tmdb/scan/expand-info', async () => {
    const allExec = spiderService.getAllExecutableSearchableSites();
    const sel = siteHealthService.selectDeepExpandSites(allExec);
    const panSouEnabled = pansouService.isEnabled();
    return {
      backupWorkingCount: sel.backupWorkingCount,
      backupPanCount: sel.backupPanCount,
      cooldownCount: sel.cooldownCount,
      untestedCount: sel.untestedCount,
      panSouEnabled,
      totalExpandable: sel.sites.length + (panSouEnabled ? 1 : 0),
    };
  });

  app.post('/api/tmdb/scan/start', async (req, reply) => {
    const body = (req.body ?? {}) as {
      type?: TMDBMediaType;
      id?: number;
      season?: number;
      title?: string;
      keyword?: string;
      extraKeywords?: string[];
      includePage2?: boolean;
      mode?: ScanJobMode;
      tier?: SearchTier;
      force?: boolean;
    };
    const keyword = (body.keyword || '').trim();
    if (
      (body.type !== 'movie' && body.type !== 'tv') ||
      !Number.isFinite(body.id) ||
      !keyword
    ) {
      reply.code(400).send({ error: '缺少有效的检索参数' });
      return;
    }
    const mode: ScanJobMode =
      body.mode === 'jar' || body.mode === 'deep' || body.mode === 'supplement'
        ? body.mode
        : 'full';
    const tier: SearchTier | undefined =
      body.tier === 'curated' || body.tier === 'rest' || body.tier === 'full'
        ? body.tier
        : undefined;
    const job = tmdbScanJobService.startJob({
      mediaType: body.type,
      tmdbId: body.id!,
      season: Math.max(1, Number(body.season || 1) || 1),
      title: (body.title || keyword).trim(),
      keyword,
      extraKeywords: Array.isArray(body.extraKeywords) ? body.extraKeywords : undefined,
      includePage2: Boolean(body.includePage2),
      mode,
      tier,
      force: Boolean(body.force),
    });
    return { job };
  });

  app.post('/api/tmdb/scan/cancel', async (req, reply) => {
    const body = (req.body ?? {}) as { workKey?: string; type?: TMDBMediaType; id?: number };
    const workKey =
      body.workKey ||
      ((body.type === 'movie' || body.type === 'tv') && Number.isFinite(body.id)
        ? `${body.type}_${body.id}`
        : '');
    if (!workKey) {
      reply.code(400).send({ error: '缺少 workKey' });
      return;
    }
    return { ok: tmdbScanJobService.cancelJob(workKey) };
  });

  app.get('/api/tmdb/scan/stream', async (req, reply) => {
    const query = req.query as { workKey?: string; type?: string; id?: string };
    const workKey =
      (query.workKey || '').trim() ||
      ((query.type === 'movie' || query.type === 'tv') && Number.isFinite(Number(query.id))
        ? `${query.type}_${Number(query.id)}`
        : '');
    if (!workKey) {
      reply.code(400).send({ error: '缺少 workKey' });
      return;
    }

    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    let closed = false;
    const sendEvent = (payload: Record<string, unknown>) => {
      if (closed || raw.writableEnded) return;
      raw.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    const unsub = tmdbScanJobService.subscribe(workKey, evt => {
      sendEvent(evt as unknown as Record<string, unknown>);
      if (
        evt.type === 'done' ||
        evt.type === 'error' ||
        evt.type === 'cancelled' ||
        (evt.type === 'snapshot' &&
          evt.job.state !== 'starting' &&
          evt.job.state !== 'searching')
      ) {
        if (!raw.writableEnded) raw.end();
      }
    });

    if (!unsub) {
      sendEvent({ type: 'none', workKey });
      if (!raw.writableEnded) raw.end();
      return;
    }

    // 客户端断开仅取消订阅，绝不中止服务端后台任务
    req.raw.on('close', () => {
      closed = true;
      unsub();
    });
  });

  // TMDB 热门发现榜单（趋势 / 热门电影 / 热门剧集 / 高分电影 / 高分剧集）
  app.get('/api/tmdb/discover', async (req, reply) => {
    const query = req.query as { category?: string; page?: string };
    const allowed = ['trending', 'movie_popular', 'tv_popular', 'movie_top', 'tv_top'] as const;
    const cat = allowed.includes(query.category as (typeof allowed)[number])
      ? (query.category as (typeof allowed)[number])
      : 'trending';
    const page = Math.max(1, Number.parseInt(query.page || '1', 10) || 1);
    try {
      return await tmdbService.discover(cat, page);
    } catch (err) {
      reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // TMDB 多维片库筛选（片型 / 多选题材 / 地区 / 年代 / 最低评分 / 排序）
  app.get('/api/tmdb/discover/filter', async (req, reply) => {
    const query = req.query as {
      mediaType?: string;
      genres?: string;
      region?: string;
      year?: string;
      minRating?: string;
      sortBy?: string;
      maxVotes?: string;
      page?: string;
    };
    const mediaType: TMDBMediaType = query.mediaType === 'tv' ? 'tv' : 'movie';
    const genres = query.genres
      ? query.genres
          .split(',')
          .map(s => Number.parseInt(s.trim(), 10))
          .filter(n => Number.isInteger(n) && n > 0)
      : [];
    const minRating = query.minRating ? Number.parseFloat(query.minRating) : 0;
    const maxVotes = query.maxVotes ? Number.parseInt(query.maxVotes, 10) : 0;
    const page = Math.max(1, Number.parseInt(query.page || '1', 10) || 1);
    try {
      return await tmdbService.filterDiscover({
        mediaType,
        genres,
        region: query.region || '',
        year: query.year || '',
        minRating: Number.isFinite(minRating) ? minRating : 0,
        sortBy: (query.sortBy || 'popularity.desc') as TMDBDiscoverSortBy,
        maxVotes: Number.isFinite(maxVotes) && maxVotes > 0 ? maxVotes : undefined,
        page,
      });
    } catch (err) {
      reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // 按剧集保存的跳过片头/片尾配置
  app.get('/api/player/skip', async req => {
    const query = req.query as { key?: string };
    if (!query.key?.trim()) {
      return { introSec: 0, outroSec: 0, autoNext: true };
    }
    return store.getSkipConfig(query.key.trim());
  });

  app.post('/api/player/skip', async (req, reply) => {
    const body = (req.body ?? {}) as {
      key?: string;
      introSec?: number;
      outroSec?: number;
      autoNext?: boolean;
    };
    if (!body.key?.trim()) {
      reply.code(400).send({ error: '缺少剧集标识 key' });
      return;
    }
    return store.setSkipConfig(body.key.trim(), {
      introSec: body.introSec,
      outroSec: body.outroSec,
      autoNext: body.autoNext,
    });
  });

  app.get('/api/tmdb/search', async (req, reply) => {
    const query = req.query as { q?: string };
    const q = (query.q || '').trim();
    if (!q) {
      return { items: [], people: [], parsedQuery: '', season: null };
    }
    try {
      const parsed = parseTitle(q);
      const searchWord = parsed.query || q;
      const { items, people } = await tmdbService.searchWithPeople(searchWord);
      return { items, people, parsedQuery: searchWord, season: parsed.season };
    } catch (err) {
      reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/tmdb/person', async (req, reply) => {
    const query = req.query as { id?: string };
    const id = Number.parseInt(query.id || '', 10);
    if (!Number.isFinite(id) || id <= 0) {
      reply.code(400).send({ error: '缺少有效的 TMDB 影人 id' });
      return;
    }
    try {
      const person = await tmdbService.loadPerson(id);
      if (!person) {
        reply.code(404).send({ error: '无法获取 TMDB 影人资料' });
        return;
      }
      return { person };
    } catch (err) {
      reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/tmdb/detail', async (req, reply) => {
    const query = req.query as { type?: string; id?: string; season?: string };
    const mediaType: TMDBMediaType | null =
      query.type === 'movie' || query.type === 'tv' ? query.type : null;
    const id = Number.parseInt(query.id || '', 10);
    const season = Number.parseInt(query.season || '1', 10) || 1;
    if (!mediaType || !Number.isFinite(id)) {
      reply.code(400).send({ error: '缺少有效的 TMDB mediaType 或 id' });
      return;
    }
    const metadata = await tmdbService.loadById(mediaType, id, season);
    if (!metadata) {
      reply.code(404).send({ error: '无法获取 TMDB 作品资料' });
      return;
    }
    return { metadata };
  });

  app.post('/api/tmdb/match', async req => {
    const body = (req.body ?? {}) as {
      siteKey?: string;
      vodName?: string;
      year?: string;
      episodeCount?: number;
      episodeNames?: string[];
      season?: number;
    };
    if (!body.siteKey || !body.vodName) {
      return { metadata: null, matchedEpisodes: [] };
    }
    const metadata = await tmdbService.metadataForSite({
      siteKey: body.siteKey,
      vodName: body.vodName,
      year: body.year,
      episodeCount: Number(body.episodeCount ?? 1),
      seasonOverride: typeof body.season === 'number' ? body.season : undefined,
    });
    const matchedEpisodes =
      metadata && Array.isArray(body.episodeNames) && body.episodeNames.length > 0
        ? matchEpisodesBatch(body.episodeNames, metadata)
        : [];
    return { metadata, matchedEpisodes };
  });

  app.post('/api/tmdb/override', async (req, reply) => {
    const body = (req.body ?? {}) as {
      siteKey?: string;
      vodName?: string;
      mediaType?: TMDBMediaType | null;
      tmdbID?: number | null;
    };
    if (!body.siteKey || !body.vodName) {
      reply.code(400).send({ error: '缺少 siteKey 或 vodName' });
      return;
    }
    tmdbService.setOverride(body.siteKey, body.vodName, body.mediaType ?? null, body.tmdbID ?? null);
    return { ok: true };
  });

  // 单集手动对应 TMDB 分集（与 iOS episodeOverrides 一致）
  app.get('/api/tmdb/episodes/overrides', async req => {
    const query = req.query as { key?: string };
    if (!query.key) return { overrides: {} };
    return { overrides: store.getEpisodeOverrides(query.key) };
  });

  app.post('/api/tmdb/episodes/override', async (req, reply) => {
    const body = (req.body ?? {}) as {
      groupKey?: string;
      episodeName?: string;
      ref?: string | null;
    };
    if (!body.groupKey || !body.episodeName) {
      reply.code(400).send({ error: '缺少 groupKey 或 episodeName' });
      return;
    }
    const overrides = store.setEpisodeOverride(body.groupKey, body.episodeName, body.ref ?? null);
    return { overrides };
  });

  // AI 辅助分集匹配设置与执行
  app.get('/api/tmdb/ai/settings', async () => ({
    ...store.getAiMatchSettings(),
    cachedCount: aiMatcherService.cachedCount(),
  }));

  app.post('/api/tmdb/ai/settings', async req => {
    const body = (req.body ?? {}) as {
      enabled?: boolean;
      baseURL?: string;
      apiKey?: string;
      model?: string;
    };
    return {
      ...store.updateAiMatchSettings(body),
      cachedCount: aiMatcherService.cachedCount(),
    };
  });

  app.post('/api/tmdb/ai/test', async (_req, reply) => {
    try {
      return await aiMatcherService.testConnection();
    } catch (err) {
      reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/tmdb/ai/cache', async () => {
    aiMatcherService.clearCache();
    return { ok: true, cachedCount: 0 };
  });

  // 弹幕设置与弹幕数据拉取/搜索
  app.get('/api/danmaku/settings', async () => {
    const settings = store.getDanmakuSettings();
    return {
      ...settings,
      sources: danmakuService.getAvailableSources(),
      bindingCount: Object.keys(settings.bindings).length,
    };
  });

  app.post('/api/danmaku/settings', async req => {
    const body = (req.body ?? {}) as Partial<DanmakuSettings>;
    const updated = store.updateDanmakuSettings(body);
    return {
      ...updated,
      sources: danmakuService.getAvailableSources(),
      bindingCount: Object.keys(updated.bindings).length,
    };
  });

  app.post('/api/danmaku/test', async (req, reply) => {
    const body = (req.body ?? {}) as { sourceId?: string; apiBase?: string };
    try {
      return await danmakuService.testSource({
        sourceId: body.sourceId,
        apiBase: body.apiBase,
      });
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        reply.code(403).send({ error: err.message });
        return;
      }
      reply.code(400).send({ error: err instanceof Error ? err.message : '弹幕库测试失败' });
    }
  });

  app.post('/api/danmaku/binding', async (req, reply) => {
    const body = (req.body ?? {}) as {
      key?: string;
      binding?: {
        providerId?: string;
        providerLabel?: string;
        animeId?: string;
        animeTitle?: string;
      } | null;
    };
    const key = body.key?.trim();
    if (!key) {
      reply.code(400).send({ error: '缺少剧集标识 key' });
      return;
    }
    if (body.binding === null) {
      const bindings = store.setDanmakuBinding(key, null);
      return { ok: true, binding: null, bindingCount: Object.keys(bindings).length };
    }
    const b = body.binding;
    if (!b?.providerId?.trim() || !b?.animeId?.trim() || !b?.animeTitle?.trim()) {
      reply.code(400).send({ error: '缺少有效的弹幕作品绑定信息' });
      return;
    }
    const nextBinding = {
      providerId: b.providerId.trim(),
      providerLabel: b.providerLabel?.trim() || b.providerId.trim(),
      animeId: b.animeId.trim(),
      animeTitle: b.animeTitle.trim(),
      updatedAt: Date.now(),
    };
    const bindings = store.setDanmakuBinding(key, nextBinding);
    return { ok: true, binding: nextBinding, bindingCount: Object.keys(bindings).length };
  });

  app.delete('/api/danmaku/bindings', async () => {
    store.clearDanmakuBindings();
    return { ok: true, bindingCount: 0 };
  });

  app.get('/api/danmaku/fetch', async (req, reply) => {
    const query = req.query as { url?: string };
    if (!query.url?.trim()) {
      reply.code(400).send({ error: '缺少弹幕地址 url' });
      return;
    }
    try {
      const items = await danmakuService.fetchFromUrl(query.url);
      return { items, count: items.length };
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        reply.code(403).send({ error: err.message });
        return;
      }
      reply.code(502).send({ error: err instanceof Error ? err.message : '拉取弹幕失败' });
    }
  });

  app.get('/api/danmaku/search', async (req, reply) => {
    const query = req.query as { keyword?: string; episode?: string; sourceId?: string };
    if (!query.keyword?.trim()) {
      return { animes: [] };
    }
    try {
      const animes = await danmakuService.search(query.keyword, query.episode, query.sourceId);
      return { animes };
    } catch (err) {
      reply.code(502).send({ error: err instanceof Error ? err.message : '搜索弹幕失败' });
    }
  });

  app.get('/api/danmaku/episode/:episodeId', async (req, reply) => {
    const { episodeId } = req.params as { episodeId: string };
    const query = req.query as { providerId?: string };
    try {
      const items = await danmakuService.fetchByEpisodeId(episodeId, query.providerId);
      return { items, count: items.length };
    } catch (err) {
      reply.code(502).send({ error: err instanceof Error ? err.message : '获取分集弹幕失败' });
    }
  });

  app.get('/api/danmaku/auto', async req => {
    const query = req.query as {
      title?: string;
      mgtvVideo?: string;
      episode?: string;
      episodeTitle?: string;
      tmdbTitle?: string;
      originalTitle?: string;
      year?: string;
      season?: string;
      episodeNumber?: string;
      mediaType?: string;
      episodeCount?: string;
      bindingKey?: string;
      sourceId?: string;
      ignoreBinding?: string;
    };
    const title = (query.title || '').trim();
    if (!title) {
      return {
        items: [],
        count: 0,
        sourceLabel: null,
        activeCandidateId: null,
        matchedProviderId: null,
        matchedAnimeId: null,
        matchedAnimeTitle: null,
        usedBinding: false,
        candidates: [],
        notice: null,
      };
    }
    const parsedSeason = Number.parseInt(query.season || '', 10);
    const parsedEpNum = Number.parseInt(query.episodeNumber || '', 10);
    const parsedEpCount = Number.parseInt(query.episodeCount || '', 10);
    const mediaType: TMDBMediaType | undefined =
      query.mediaType === 'movie' || query.mediaType === 'tv' ? query.mediaType : undefined;
    try {
      const res = await danmakuService.autoMatch({
        title,
        mgtvVideo: query.mgtvVideo,
        episode: query.episode,
        episodeTitle: query.episodeTitle,
        tmdbTitle: query.tmdbTitle,
        originalTitle: query.originalTitle,
        year: query.year,
        season: Number.isFinite(parsedSeason) ? parsedSeason : undefined,
        episodeNumber: Number.isFinite(parsedEpNum) ? parsedEpNum : undefined,
        mediaType,
        episodeCount: Number.isFinite(parsedEpCount) ? parsedEpCount : undefined,
        bindingKey: query.bindingKey,
        sourceId: query.sourceId,
        ignoreBinding: query.ignoreBinding === '1' || query.ignoreBinding === 'true',
      });
      return {
        items: res.items,
        count: res.items.length,
        sourceLabel: res.sourceLabel,
        activeCandidateId: res.activeCandidateId,
        matchedProviderId: res.matchedProviderId,
        matchedAnimeId: res.matchedAnimeId,
        matchedAnimeTitle: res.matchedAnimeTitle,
        usedBinding: res.usedBinding,
        candidates: res.candidates,
        notice: res.notice ?? null,
      };
    } catch {
      return {
        items: [],
        count: 0,
        sourceLabel: null,
        activeCandidateId: null,
        matchedProviderId: null,
        matchedAnimeId: null,
        matchedAnimeTitle: null,
        usedBinding: false,
        candidates: [],
        notice: '自动匹配弹幕出错，可手动搜索或切换弹幕库',
      };
    }
  });

  // 在线字幕搜索与代理转码（UTF-8）下载
  app.get('/api/subtitles/search', async (req, reply) => {
    const q = req.query as {
      keyword?: string;
      title?: string;
      originalTitle?: string;
      fileName?: string;
      season?: string;
      episode?: string;
      tmdbId?: string;
      mediaType?: string;
      imdbId?: string;
      provider?: string;
      lang?: string;
    };

    const parsedSeason = Number.parseInt(q.season || '', 10);
    const parsedEpisode = Number.parseInt(q.episode || '', 10);
    const parsedTmdbId = Number.parseInt(q.tmdbId || '', 10);
    const mediaType: TMDBMediaType | undefined =
      q.mediaType === 'movie' || q.mediaType === 'tv' ? q.mediaType : undefined;
    const provider: SubtitleProviderId =
      q.provider === 'xunlei' || q.provider === 'opensubtitles' ? q.provider : 'all';
    const lang: SubtitleLangFilter =
      q.lang === 'zh-Hans' || q.lang === 'zh-Hant' || q.lang === 'bilingual' || q.lang === 'en'
        ? q.lang
        : 'all';

    if (!q.keyword?.trim() && !q.title?.trim() && !q.fileName?.trim() && !q.imdbId?.trim()) {
      return reply.code(400).send({ error: '请提供搜索关键词、片名或文件名' });
    }

    try {
      return await subtitleService.search({
        keyword: q.keyword,
        title: q.title,
        originalTitle: q.originalTitle,
        fileName: q.fileName,
        season: Number.isFinite(parsedSeason) ? parsedSeason : undefined,
        episode: Number.isFinite(parsedEpisode) ? parsedEpisode : undefined,
        tmdbId: Number.isFinite(parsedTmdbId) ? parsedTmdbId : undefined,
        mediaType,
        imdbId: q.imdbId,
        provider,
        lang,
      });
    } catch (err) {
      return reply.code(502).send({
        error: err instanceof Error ? err.message : '在线字幕搜索失败',
      });
    }
  });

  app.get('/api/subtitles/download', async (req, reply) => {
    const q = req.query as {
      url?: string;
      format?: string;
      name?: string;
      lang?: string;
    };
    const rawUrl = (q.url || '').trim();
    if (!rawUrl) {
      return reply.code(400).send({ error: '缺少字幕地址参数 url' });
    }
    try {
      const payload = await subtitleService.download({
        url: rawUrl,
        format: q.format,
        fileName: q.name,
        lang: q.lang,
      });
      reply.header('Content-Type', payload.contentType);
      reply.header('Cache-Control', 'private, max-age=1800');
      reply.header(
        'Content-Disposition',
        `inline; filename*=UTF-8''${encodeURIComponent(payload.fileName)}`,
      );
      return reply.send(payload.text);
    } catch (err) {
      return reply.code(502).send({
        error: err instanceof Error ? err.message : '字幕下载失败',
      });
    }
  });

  // 站点管理偏好、持久化健康评分与服务端托管后台体检
  app.get('/api/sites/prefs', async () => store.getSitePrefs());

  app.get('/api/settings/pansou', async () => {
    return store.getPanSouSettings();
  });

  app.put('/api/settings/pansou', async req => {
    const body = (req.body ?? {}) as Partial<PanSouSettings>;
    return store.updatePanSouSettings(body);
  });

  app.post('/api/settings/pansou/test', async req => {
    const body = (req.body ?? {}) as Partial<PanSouSettings>;
    return pansouService.testConnection(body);
  });

  app.post('/api/sites/prefs', async req => {
    const body = (req.body ?? {}) as Partial<SitePrefs>;
    const prefs = store.updateSitePrefs(body);
    return {
      ...prefs,
      snapshot: configService.getSnapshot(),
    };
  });

  app.get('/api/sites/health', async req => {
    const query = req.query as { slowMs?: string };
    const slowMs = Number.parseInt(query.slowMs || '', 10);
    const execSites = siteProbeJobService.getExecutableSites();
    const { disabledKeys } = store.getSitePrefs();
    const data = siteHealthService.getOverviewAndRecords(
      execSites,
      disabledKeys,
      Number.isFinite(slowMs) && slowMs >= 500 ? slowMs : 3_000,
    );
    return {
      ...data,
      probeJob: siteProbeJobService.getSummary(),
      searchPolicy: store.getSiteSearchPolicy(),
      schedule: siteProbeJobService.getScheduleStatus(),
      scopeCounts: siteProbeJobService.getSiteScopeCounts(),
    };
  });

  // 站点健康度仅由设置页健康体检更新，日常播放/筛选上报直接忽略，不改动健康度
  app.post('/api/sites/health/quality-sample', async () => {
    return { ok: true, ignored: true };
  });

  app.post('/api/sites/probe/start', async (req, reply) => {
    const body = (req.body ?? {}) as {
      mode?: SiteProbeMode;
      scope?: SiteProbeScope;
      keyword?: string;
    };
    const mode: SiteProbeMode =
      body.mode === 'home' ? 'home' : body.mode === 'quick' ? 'quick' : 'deep';
    const scope: SiteProbeScope =
      body.scope === 'all' ? 'all' : body.scope === 'jar' ? 'jar' : 'enabled';
    if (scope === 'jar' && !jarBridgeService.isReadyForSearch()) {
      reply.code(400).send({ error: '请先在上方「Android JAR 桥接」中启动模拟器或配置外部地址后再体检 JAR 站点' });
      return;
    }
    const job = siteProbeJobService.start({
      mode,
      scope,
      keyword: typeof body.keyword === 'string' ? body.keyword : undefined,
      trigger: 'manual',
    });
    return { job };
  });

  app.post('/api/sites/probe/cancel', async () => {
    return { job: siteProbeJobService.cancel() };
  });

  app.post('/api/sites/clean', async (req, reply) => {
    const body = (req.body ?? {}) as {
      action?: SiteCleanAction;
      maxLatencyMs?: number;
      topN?: number;
      keys?: string[];
    };
    const validActions: SiteCleanAction[] = [
      'disable_failed',
      'disable_slow',
      'disable_empty_search',
      'disable_low_quality',
      'disable_duplicates',
      'disable_non_vod',
      'disable_cooldown',
      'keep_healthy',
      'keep_top_n',
      'clear_cooldown',
      'reset_health',
    ];
    if (!body.action || !validActions.includes(body.action)) {
      reply.code(400).send({ error: '无效的清洗操作' });
      return;
    }
    const execSites = siteProbeJobService.getExecutableSites();
    const result = siteHealthService.cleanSites(execSites, body.action, {
      maxLatencyMs: body.maxLatencyMs,
      topN: body.topN,
      keys: Array.isArray(body.keys) ? body.keys : undefined,
    });
    const prefs = store.getSitePrefs();
    const health = siteHealthService.getOverviewAndRecords(execSites, prefs.disabledKeys);
    return {
      ...result,
      prefs,
      snapshot: configService.getSnapshot(),
      overview: health.overview,
      records: health.records,
    };
  });

  app.get('/api/sites/probe/stream', async (req, reply) => {
    const query = req.query as {
      autostart?: string;
      mode?: string;
      scope?: string;
      keyword?: string;
    };
    if (query.autostart === '1' && !siteProbeJobService.isRunning()) {
      const mode: SiteProbeMode =
        query.mode === 'home' ? 'home' : query.mode === 'quick' ? 'quick' : 'deep';
      const scope: SiteProbeScope =
        query.scope === 'all' ? 'all' : query.scope === 'jar' ? 'jar' : 'enabled';
      siteProbeJobService.start({
        mode,
        scope,
        keyword: query.keyword,
        trigger: 'manual',
      });
    }

    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    let closed = false;
    const sendEvent = (payload: Record<string, unknown>) => {
      if (closed || raw.writableEnded) return;
      raw.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    const unsub = siteProbeJobService.subscribe(evt => {
      sendEvent(evt as unknown as Record<string, unknown>);
      if (
        evt.type === 'done' ||
        evt.type === 'cancelled' ||
        evt.type === 'error' ||
        (evt.type === 'snapshot' && evt.job.state !== 'running')
      ) {
        if (!raw.writableEnded) raw.end();
      }
    });

    req.raw.on('close', () => {
      closed = true;
      unsub();
    });
  });

  // 数据备份与恢复
  app.get('/api/backup/export', async (_req, reply) => {
    const backup = store.exportBackup();
    const dateTag = new Date().toISOString().slice(0, 10);
    reply
      .header('Content-Type', 'application/json; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="tvbox-web-backup-${dateTag}.json"`)
      .send(JSON.stringify(backup, null, 2));
  });

  app.post('/api/backup/import', async (req, reply) => {
    const body = (req.body ?? {}) as {
      mode?: 'merge' | 'replace';
      data?: { state?: Partial<StoredState> } | Partial<StoredState>;
    };
    const rawState =
      body.data && typeof body.data === 'object' && 'state' in body.data && body.data.state
        ? body.data.state
        : (body.data as Partial<StoredState> | undefined);
    if (!rawState || typeof rawState !== 'object') {
      reply.code(400).send({ error: '无效的备份 JSON 数据' });
      return;
    }
    const mode = body.mode === 'replace' ? 'replace' : 'merge';
    const summary = store.importBackup(rawState, mode);
    return { ok: true, ...summary };
  });

  app.post('/api/tmdb/ai/match', async req => {
    const body = (req.body ?? {}) as {
      groupKey?: string;
      title?: string;
      names?: string[];
      tmdbType?: TMDBMediaType;
      tmdbID?: number;
      season?: number;
    };
    if (!aiMatcherService.isConfigured() || !body.groupKey || !body.names?.length || !body.tmdbID) {
      return { matches: {} };
    }
    const metadata = await tmdbService.loadById(body.tmdbType || 'tv', body.tmdbID, body.season || 1);
    if (!metadata) return { matches: {} };
    const matches = await aiMatcherService.matchPending({
      groupKey: body.groupKey,
      title: body.title || metadata.title,
      names: body.names,
      metadata,
    });
    return { matches };
  });

  // 打包下载浏览器直连扩展（Chrome / Edge MV3，自动注入网盘播放请求头实现 0 服务器流量）
  app.get('/api/extension/direct-play.zip', async (_req, reply) => {
    const extDir = resolveExtensionSourceDir();
    if (!extDir) {
      reply.code(404).send({ error: '未找到直连扩展文件目录' });
      return;
    }
    const entries = fs
      .readdirSync(extDir, { withFileTypes: true })
      .filter(ent => ent.isFile() && !ent.name.startsWith('.'))
      .sort((a, b) => a.name.localeCompare(b.name));
    const files = entries.map(ent => ({
      name: `cinebox-direct-play-extension/${ent.name}`,
      data: fs.readFileSync(path.join(extDir, ent.name)),
    }));
    const zipBuf = buildStoredZip(files);
    reply
      .code(200)
      .header('Content-Type', 'application/zip')
      .header('Content-Disposition', 'attachment; filename="cinebox-direct-play-extension.zip"')
      .header('Cache-Control', 'no-cache')
      .send(zipBuf);
  });

  // 客户端（Android / iOS / Windows）最新 GitHub Release 版本检测（服务端缓存，规避客户端直连 GitHub API 限流/超时）
  app.get('/api/shell/latest-release', async (req, reply) => {
    const query = req.query as { force?: string };
    const force = query.force === '1' || query.force === 'true';
    try {
      const info = await getShellLatestRelease({ force });
      return info;
    } catch (err) {
      reply.code(502).send({
        error: err instanceof Error ? err.message : '获取最新客户端版本失败',
      });
    }
  });

  await registerLiveRoutes(app);
  await registerMusicRoutes(app);
}
