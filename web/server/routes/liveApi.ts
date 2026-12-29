import type { FastifyInstance } from 'fastify';
import {
  extractCookieHeader,
  generateBilibiliQrLogin,
  pollBilibiliQrLogin,
} from '../services/live/auth.js';
import { liveDanmakuHub } from '../services/live/danmakuHub.js';
import { fetchProxiedEmojiImage, normalizeAllowedEmojiUrl } from '../services/live/emoji.js';
import { iptvService } from '../services/live/iptv.js';
import type { IptvSourceConfig } from '../services/live/iptvTypes.js';
import {
  getSportsConfig,
  getSportsMatchById,
  getSportsSchedule,
  ingestClientZhibo90Html,
  prewarmSportsCache,
  resolveSportsExternalLink,
  updateSportsConfig,
} from '../services/sports/index.js';
import {
  getJrskanChannels,
  getJrskanScoreDetail,
  resolveJrskanStream,
  validateJrskanPlayPath,
  validateJrskanSteamId,
} from '../services/sports/jrskan.js';
import { get365ScoreDetail, get365UpcomingMatches } from '../services/sports/scores365.js';
import type { SportCategory } from '../services/sports/types.js';
import {
  fetchWikisportStreams,
  getCachedWikisportSignal,
  invalidateCachedWikisportSignal,
  resolveWikisportPlayUrl,
  setCachedWikisportSignal,
} from '../services/sports/wikisport.js';
import {
  checkFavoritesStatus,
  getLiveRecommend,
  getLiveRoomStatus,
  LIVE_CATEGORIES,
  parseLiveInput,
  resolveLiveRoom,
  searchLiveRooms,
} from '../services/live/index.js';
import type {
  LiveDualPreset,
  LiveMultiPreset,
  LivePlatform,
  LiveSettings,
  WebLivePlatform,
} from '../services/live/types.js';
import { proxyService } from '../services/proxy.js';
import { store } from '../services/store.js';
import { memberId } from '../services/accounts.js';
import { shareableHeaders } from '../services/auth.js';

function isWebPlatform(v: string): v is WebLivePlatform {
  return v === 'bilibili' || v === 'huya' || v === 'douyu' || v === 'douyin';
}

function isDanmakuPlatform(v: string): v is WebLivePlatform {
  return v === 'bilibili' || v === 'huya' || v === 'douyu' || v === 'douyin';
}

function isLivePlatform(v: string): v is LivePlatform {
  return v === 'bilibili' || v === 'huya' || v === 'douyu' || v === 'douyin' || v === 'iptv' || v === 'direct';
}

export async function registerLiveRoutes(app: FastifyInstance): Promise<void> {
  // 已禁止服务端直播流代理以节省 VPS 流量，改为前端直连播放
  app.route<{ Params: { sessionId: string }; Querystring: { u?: string } }>({
    method: ['GET', 'HEAD'],
    url: '/api/proxy/live/:sessionId',
    handler: async (_req, reply) => {
      reply.code(403).send({
        error: '已禁止服务端直播流代理以节省 VPS 流量，请使用浏览器直连或直连扩展播放',
      });
    },
  });

  // 分类元数据
  app.get('/api/live/categories', async () => ({
    categories: LIVE_CATEGORIES.map(({ id, label }) => ({ id, label })),
  }));

  // 热门聚合列表
  app.get<{
    Querystring: { platform?: string; category?: string; page?: string };
  }>('/api/live/recommend', async req => {
    const platRaw = (req.query.platform || 'all').toLowerCase();
    const platform: WebLivePlatform | 'all' = isWebPlatform(platRaw) ? platRaw : 'all';
    const category = (req.query.category || 'all').trim();
    const page = Math.max(1, Number.parseInt(req.query.page || '1', 10) || 1);
    return getLiveRecommend(platform, category, page);
  });

  // 聚合搜索
  app.get<{
    Querystring: { q?: string; platform?: string; page?: string };
  }>('/api/live/search', async req => {
    const keyword = (req.query.q || '').trim();
    const platRaw = (req.query.platform || 'all').toLowerCase();
    const platform: WebLivePlatform | 'all' = isWebPlatform(platRaw) ? platRaw : 'all';
    const page = Math.max(1, Number.parseInt(req.query.page || '1', 10) || 1);
    return searchLiveRooms(keyword, platform, page);
  });

  // 链接 / 房间号快捷解析
  app.post('/api/live/parse', async (req, reply) => {
    const body = (req.body ?? {}) as { input?: string };
    try {
      return await parseLiveInput(String(body.input || ''));
    } catch (err) {
      reply.code(400).send({ error: err instanceof Error ? err.message : '解析失败' });
    }
  });

  // 获取可播放流与画质/线路列表
  app.get<{
    Querystring: {
      platform?: string;
      roomId?: string;
      quality?: string;
      line?: string;
      refresh?: string;
    };
  }>('/api/live/resolve', async (req, reply) => {
    const platform = (req.query.platform || '').toLowerCase();
    const roomId = (req.query.roomId || '').trim();
    if (!isLivePlatform(platform) || !roomId) {
      reply.code(400).send({ error: '请提供有效的 platform 与 roomId' });
      return;
    }
    const quality = req.query.quality !== undefined ? Number(req.query.quality) : undefined;
    const line = typeof req.query.line === 'string' ? req.query.line : undefined;
    const bypassCache = req.query.refresh === '1';
    try {
      const room = await resolveLiveRoom(
        platform,
        roomId,
        Number.isFinite(quality) ? quality : undefined,
        line,
        bypassCache,
      );
      return memberId() ? { ...room, sources: room.sources.filter(s => shareableHeaders(s.headers)) } : room;
    } catch (err) {
      reply.code(502).send({ error: err instanceof Error ? err.message : '解析直播流失败' });
    }
  });

  // 单房间状态
  app.get<{
    Querystring: { platform?: string; roomId?: string; refresh?: string };
  }>('/api/live/status', async (req, reply) => {
    const platform = (req.query.platform || '').toLowerCase();
    const roomId = (req.query.roomId || '').trim();
    if (!isLivePlatform(platform) || !roomId) {
      reply.code(400).send({ error: '缺少 platform 或 roomId' });
      return;
    }
    try {
      return await getLiveRoomStatus(platform, roomId, req.query.refresh === '1');
    } catch (err) {
      reply.code(502).send({ error: err instanceof Error ? err.message : '查询状态失败' });
    }
  });

  // 实时弹幕 SSE 流（后端共享连接，支持 B 站 / 虎牙 / 斗鱼 / 抖音）
  app.get<{
    Querystring: { platform?: string; roomId?: string };
  }>('/api/live/danmaku/stream', async (req, reply) => {
    const platform = (req.query.platform || '').toLowerCase();
    const roomId = (req.query.roomId || '').trim();
    if (!isDanmakuPlatform(platform) || !roomId) {
      reply.code(400).send({ error: '暂仅支持 bilibili / huya / douyu / douyin 实时弹幕' });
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

    const writeEvent = (data: unknown) => {
      if (raw.writableEnded || raw.destroyed) return;
      raw.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    const unsubscribe = liveDanmakuHub.subscribe(
      platform,
      roomId,
      () =>
        platform === 'douyin'
          ? store.getLiveSettings().douyinCookie
          : store.getLiveSettings().bilibiliCookie,
      ev => writeEvent(ev),
    );

    const pingTimer = setInterval(() => {
      if (raw.writableEnded || raw.destroyed) return;
      raw.write(': ping\n\n');
    }, 20_000);

    const cleanup = () => {
      clearInterval(pingTimer);
      unsubscribe();
      if (!raw.writableEnded) {
        try {
          raw.end();
        } catch {
          // ignore
        }
      }
    };

    req.raw.on('close', cleanup);
    req.raw.on('error', cleanup);
  });

  // 多屏多路聚合实时弹幕 SSE 流（单连接复用，避免多路 SSE 占满浏览器 HTTP/1.1 连接池）
  app.get<{
    Querystring: { rooms?: string };
  }>('/api/live/danmaku/multi-stream', async (req, reply) => {
    const rawRooms = (req.query.rooms || '').trim();
    const targets: Array<{ platform: WebLivePlatform; roomId: string }> = [];
    const seen = new Set<string>();

    for (const part of rawRooms.split(',')) {
      const trimmed = part.trim();
      const sep = trimmed.indexOf(':');
      if (sep <= 0) continue;
      const platform = trimmed.slice(0, sep).toLowerCase();
      const roomId = trimmed.slice(sep + 1).trim();
      if (!isDanmakuPlatform(platform) || !roomId) continue;
      const key = `${platform}:${roomId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      targets.push({ platform, roomId });
      if (targets.length >= 12) break;
    }

    if (targets.length === 0) {
      reply.code(400).send({ error: '缺少有效的弹幕房间列表（支持 bilibili / huya / douyu / douyin）' });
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

    const writeEvent = (data: unknown) => {
      if (raw.writableEnded || raw.destroyed) return;
      raw.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    const unsubscribers = targets.map(({ platform, roomId }) =>
      liveDanmakuHub.subscribe(
        platform,
        roomId,
        () =>
          platform === 'douyin'
            ? store.getLiveSettings().douyinCookie
            : store.getLiveSettings().bilibiliCookie,
        ev => writeEvent(ev),
      ),
    );

    const pingTimer = setInterval(() => {
      if (raw.writableEnded || raw.destroyed) return;
      raw.write(': ping\n\n');
    }, 20_000);

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearInterval(pingTimer);
      for (const unsub of unsubscribers) {
        try {
          unsub();
        } catch {
          // ignore
        }
      }
      if (!raw.writableEnded) {
        try {
          raw.end();
        } catch {
          // ignore
        }
      }
    };

    req.raw.on('close', cleanup);
    req.raw.on('error', cleanup);
  });

  // 直播弹幕表情图轻量白名单代理（解决防盗链 & Canvas 跨域污染，带强缓存）
  app.get<{ Querystring: { u?: string } }>('/api/live/emoji', async (req, reply) => {
    const rawUrl = (req.query.u || '').trim();
    if (!rawUrl || !normalizeAllowedEmojiUrl(rawUrl)) {
      reply.code(400).send({ error: '无效或不在白名单内的表情地址' });
      return;
    }
    try {
      const { data, contentType } = await fetchProxiedEmojiImage(rawUrl);
      reply
        .header('Content-Type', contentType)
        .header('Cache-Control', 'private, max-age=86400, immutable')
        .send(data);
    } catch (err) {
      reply
        .code(502)
        .header('Cache-Control', 'no-store')
        .send({ error: err instanceof Error ? err.message : '加载表情图片失败' });
    }
  });

  // 收藏主播管理
  app.get<{ Querystring: { withStatus?: string; refresh?: string } }>(
    '/api/live/favorites',
    async req => {
      const items = store.getLiveFavorites();
      if (req.query.withStatus === '1') {
        const statuses = await checkFavoritesStatus(items, req.query.refresh === '1');
        return { items, statuses };
      }
      return { items };
    },
  );

  app.post('/api/live/favorites', async (req, reply) => {
    const body = (req.body ?? {}) as {
      platform?: string;
      roomId?: string;
      anchorName?: string;
      avatar?: string;
      title?: string;
    };
    if (!body.platform || !isLivePlatform(body.platform) || !body.roomId?.trim()) {
      reply.code(400).send({ error: '缺少有效的 platform 或 roomId' });
      return;
    }
    const item = store.upsertLiveFavorite({
      platform: body.platform,
      roomId: body.roomId.trim(),
      anchorName: body.anchorName || body.roomId.trim(),
      avatar: body.avatar || '',
      title: body.title || '',
    });
    return { item, items: store.getLiveFavorites() };
  });

  app.delete<{ Params: { id: string } }>('/api/live/favorites/:id', async req => {
    const id = decodeURIComponent(req.params.id);
    store.removeLiveFavorite(id);
    return { ok: true, items: store.getLiveFavorites() };
  });

  // 双房合并组合预设
  app.get('/api/live/presets/dual', async () => ({
    items: store.getLiveDualPresets(),
  }));

  app.post('/api/live/presets/dual', async (req, reply) => {
    const body = (req.body ?? {}) as Partial<LiveDualPreset>;
    if (!body.name?.trim() || !body.roomA?.roomId || !body.roomB?.roomId || !body.mix) {
      reply.code(400).send({ error: '双房组合参数不完整' });
      return;
    }
    const saved = store.saveLiveDualPreset({
      id: body.id,
      name: body.name,
      roomA: body.roomA,
      roomB: body.roomB,
      offset: Number.isFinite(body.offset) ? Number(body.offset) : 0,
      baseBuffer: body.baseBuffer === 5 || body.baseBuffer === 8 ? body.baseBuffer : 3,
      chatOffset: Number.isFinite(body.chatOffset) ? Number(body.chatOffset) : 0,
      mix: body.mix,
      miniCrop: body.miniCrop ?? {
        a: { enabled: false, x: 0, y: 0, w: 1, h: 1 },
        b: { enabled: false, x: 0, y: 0, w: 1, h: 1 },
      },
      miniTransparency: Number.isFinite(body.miniTransparency) ? Number(body.miniTransparency) : 0,
    });
    return { item: saved, items: store.getLiveDualPresets() };
  });

  app.delete<{ Params: { id: string } }>('/api/live/presets/dual/:id', async req => {
    store.removeLiveDualPreset(decodeURIComponent(req.params.id));
    return { ok: true, items: store.getLiveDualPresets() };
  });

  // 多屏同看布局预设
  app.get('/api/live/presets/multi', async () => ({
    items: store.getLiveMultiPresets(),
  }));

  app.post('/api/live/presets/multi', async (req, reply) => {
    const body = (req.body ?? {}) as Partial<LiveMultiPreset>;
    if (!body.name?.trim() || !Array.isArray(body.slots)) {
      reply.code(400).send({ error: '多屏预设参数不完整' });
      return;
    }
    const layout =
      body.layout === '1+1' || body.layout === '1+3' || body.layout === '2x2' || body.layout === '3x3'
        ? body.layout
        : '2x2';
    const saved = store.saveLiveMultiPreset({
      id: body.id,
      name: body.name,
      layout,
      slots: body.slots.slice(0, 9),
    });
    return { item: saved, items: store.getLiveMultiPresets() };
  });

  app.delete<{ Params: { id: string } }>('/api/live/presets/multi/:id', async req => {
    store.removeLiveMultiPreset(decodeURIComponent(req.params.id));
    return { ok: true, items: store.getLiveMultiPresets() };
  });

  // 直播设置（B 站 / 抖音可选 Cookie / 默认基础缓冲）
  app.get('/api/live/settings', async () => {
    const s = store.getLiveSettings();
    return {
      hasBilibiliCookie: Boolean(s.bilibiliCookie),
      bilibiliCookieMasked: !memberId() && s.bilibiliCookie
        ? `${s.bilibiliCookie.slice(0, 12)}…（已配置）`
        : '',
      hasDouyinCookie: Boolean(s.douyinCookie),
      douyinCookieMasked: !memberId() && s.douyinCookie
        ? `${s.douyinCookie.slice(0, 12)}…（已配置）`
        : '',
      defaultBaseBuffer: s.defaultBaseBuffer,
    };
  });

  app.post('/api/live/settings', async req => {
    const body = (req.body ?? {}) as Partial<LiveSettings>;
    const patch: Partial<LiveSettings> = {};
    if (typeof body.bilibiliCookie === 'string') {
      patch.bilibiliCookie = body.bilibiliCookie.trim()
        ? extractCookieHeader(body.bilibiliCookie)
        : '';
    }
    if (typeof body.douyinCookie === 'string') {
      patch.douyinCookie = body.douyinCookie.trim()
        ? extractCookieHeader(body.douyinCookie)
        : '';
    }
    if (body.defaultBaseBuffer === 3 || body.defaultBaseBuffer === 5 || body.defaultBaseBuffer === 8) {
      patch.defaultBaseBuffer = body.defaultBaseBuffer;
    }
    const updated = store.updateLiveSettings(patch);
    return {
      hasBilibiliCookie: Boolean(updated.bilibiliCookie),
      bilibiliCookieMasked: updated.bilibiliCookie
        ? `${updated.bilibiliCookie.slice(0, 12)}…（已配置）`
        : '',
      hasDouyinCookie: Boolean(updated.douyinCookie),
      douyinCookieMasked: updated.douyinCookie
        ? `${updated.douyinCookie.slice(0, 12)}…（已配置）`
        : '',
      defaultBaseBuffer: updated.defaultBaseBuffer,
    };
  });

  // B 站官方 App 扫码登录（本地生成二维码，登录成功后自动保存 Cookie）
  app.get('/api/live/auth/bilibili/qr', async (_req, reply) => {
    try {
      return await generateBilibiliQrLogin();
    } catch (err) {
      reply.code(502).send({ error: err instanceof Error ? err.message : '生成二维码失败' });
    }
  });

  app.get<{ Querystring: { qrcodeKey?: string } }>(
    '/api/live/auth/bilibili/qr/poll',
    async (req, reply) => {
      const qrcodeKey = (req.query.qrcodeKey || '').trim();
      if (!qrcodeKey) {
        reply.code(400).send({ error: '缺少 qrcodeKey' });
        return;
      }
      try {
        const result = await pollBilibiliQrLogin(qrcodeKey);
        if (result.status === 'confirmed' && result.cookie) {
          const updated = store.updateLiveSettings({ bilibiliCookie: result.cookie });
          return {
            status: result.status,
            message: result.message,
            hasBilibiliCookie: Boolean(updated.bilibiliCookie),
            bilibiliCookieMasked: updated.bilibiliCookie
              ? `${updated.bilibiliCookie.slice(0, 12)}…（已配置）`
              : '',
          };
        }
        return { status: result.status, message: result.message };
      } catch (err) {
        reply.code(502).send({ error: err instanceof Error ? err.message : '查询扫码状态失败' });
      }
    },
  );

  // ==================== IPTV 电视直播源 & EPG 接口 ====================

  app.get('/api/iptv/presets', async () => ({
    presets: iptvService.getPresets(),
  }));

  app.get('/api/iptv/sources', async () => iptvService.getSourcesWithRuntime());

  app.post('/api/iptv/sources', async (req, reply) => {
    const body = (req.body ?? {}) as Partial<IptvSourceConfig> & { presetId?: string };
    try {
      let payload: Partial<IptvSourceConfig> & { name: string };
      if (body.presetId) {
        const preset = iptvService.getPresets().find(p => p.id === body.presetId);
        if (!preset) {
          reply.code(404).send({ error: '未找到指定预设直播源' });
          return;
        }
        payload = {
          id: preset.id,
          name: preset.name,
          type: preset.type,
          url: preset.url,
          content: preset.content,
          epgUrl: preset.epgUrl,
          enabled: true,
          presetId: preset.id,
          repoUrl: preset.repoUrl,
          starsLabel: preset.starsLabel,
          builtin: true,
        };
      } else {
        const type =
          body.type === 'txt' || body.type === 'inline' || body.type === 'tvbox_lives'
            ? body.type
            : 'm3u';
        if (type === 'inline' && !body.content?.trim()) {
          reply.code(400).send({ error: '请粘贴 M3U、TVBox TXT 或 TVBox 配置 JSON 内容' });
          return;
        }
        if (type !== 'inline' && !body.url?.trim()) {
          reply.code(400).send({ error: '请填写有效的 http/https 订阅地址' });
          return;
        }
        payload = {
          id: body.id,
          name: (body.name || '').trim() || body.url?.trim() || '自定义 IPTV 源',
          type,
          url: body.url?.trim() || '',
          content: body.content,
          epgUrl: body.epgUrl?.trim() || undefined,
          ua: body.ua?.trim() || undefined,
          referer: body.referer?.trim() || undefined,
          enabled: typeof body.enabled === 'boolean' ? body.enabled : true,
        };
      }
      const item = store.upsertIptvSource(payload);
      iptvService.onSettingsChanged();
      await iptvService.refresh({ sourceId: item.id });
      return { item, ...iptvService.getSourcesWithRuntime() };
    } catch (err) {
      reply.code(400).send({ error: err instanceof Error ? err.message : '添加 IPTV 源失败' });
    }
  });

  app.patch<{ Params: { id: string } }>('/api/iptv/sources/:id', async (req, reply) => {
    const id = decodeURIComponent(req.params.id);
    const existing = store.getIptvSettings().sources.find(s => s.id === id);
    if (!existing) {
      reply.code(404).send({ error: '未找到指定 IPTV 源' });
      return;
    }
    const body = (req.body ?? {}) as Partial<IptvSourceConfig>;
    try {
      const updated = store.upsertIptvSource({
        ...existing,
        ...body,
        id: existing.id,
        name: typeof body.name === 'string' && body.name.trim() ? body.name : existing.name,
      });
      iptvService.onSettingsChanged();
      if (updated.enabled && (!existing.enabled || body.url !== undefined || body.content !== undefined)) {
        await iptvService.refresh({ sourceId: updated.id });
      }
      return { item: updated, ...iptvService.getSourcesWithRuntime() };
    } catch (err) {
      reply.code(400).send({ error: err instanceof Error ? err.message : '更新 IPTV 源失败' });
    }
  });

  app.delete<{ Params: { id: string } }>('/api/iptv/sources/:id', async req => {
    const id = decodeURIComponent(req.params.id);
    store.removeIptvSource(id);
    iptvService.onSettingsChanged();
    return { ok: true, ...iptvService.getSourcesWithRuntime() };
  });

  app.post('/api/iptv/settings', async req => {
    const body = (req.body ?? {}) as {
      epgUrls?: string[];
      autoSyncTvboxLives?: boolean;
      hideIpv6?: boolean;
    };
    const patch: Record<string, unknown> = {};
    if (Array.isArray(body.epgUrls)) patch.epgUrls = body.epgUrls;
    if (typeof body.autoSyncTvboxLives === 'boolean') {
      patch.autoSyncTvboxLives = body.autoSyncTvboxLives;
    }
    if (typeof body.hideIpv6 === 'boolean') patch.hideIpv6 = body.hideIpv6;
    store.updateIptvSettings(patch);
    iptvService.onSettingsChanged();
    if (Array.isArray(body.epgUrls) || body.autoSyncTvboxLives !== undefined) {
      await iptvService.refresh({ forceEpg: Array.isArray(body.epgUrls) });
    }
    return iptvService.getSourcesWithRuntime();
  });

  app.post('/api/iptv/refresh', async req => {
    const body = (req.body ?? {}) as { sourceId?: string; forceEpg?: boolean };
    await iptvService.refresh({
      sourceId: body.sourceId,
      forceEpg: body.forceEpg ?? true,
    });
    return iptvService.getSourcesWithRuntime();
  });

  app.get<{
    Querystring: {
      group?: string;
      q?: string;
      httpsOnly?: string;
      hideIpv6?: string;
      favoritesOnly?: string;
    };
  }>('/api/iptv/channels', async req => {
    const hideIpv6 =
      req.query.hideIpv6 === '1' ? true : req.query.hideIpv6 === '0' ? false : undefined;
    const data = await iptvService.getChannels({
      group: req.query.group,
      q: req.query.q,
      httpsOnly: req.query.httpsOnly === '1',
      hideIpv6,
      favoritesOnly: req.query.favoritesOnly === '1',
    });
    if (!memberId()) return data;
    const channels = data.channels.map(channel => ({
      ...channel, lines: channel.lines.filter(line => shareableHeaders(line.headers)),
    })).filter(channel => channel.lines.length);
    return { ...data, channels };
  });

  app.get<{ Params: { id: string } }>('/api/iptv/channels/:id/epg', async (req, reply) => {
    const id = decodeURIComponent(req.params.id);
    const data = await iptvService.getChannelEpg(id);
    if (!data.channel) {
      reply.code(404).send({ error: '未找到该 IPTV 频道' });
      return;
    }
    if (memberId()) {
      return { ...data, channel: { ...data.channel, lines: data.channel.lines.filter(line => shareableHeaders(line.headers)) } };
    }
    return data;
  });

  // ==================== Sports Schedule & Live Match Routes ====================
  prewarmSportsCache();
  const VALID_SPORTS = new Set<SportCategory>([
    'all',
    'tennis',
    'football',
    'basketball',
    'table_tennis',
    'badminton',
    'f1',
    'snooker',
    'other',
  ]);
  const toSportCategory = (v?: string): SportCategory => {
    const k = String(v || 'all').toLowerCase() as SportCategory;
    return VALID_SPORTS.has(k) ? k : 'all';
  };

  app.get('/api/sports/config', async () => {
    const cfg = getSportsConfig();
    if (memberId()) {
      return {
        ...cfg,
        relayUrl: cfg.relayUrl ? 'configured' : '',
        relayToken: '',
      };
    }
    return cfg;
  });

  app.put('/api/sports/config', async (req, reply) => {
    if (memberId()) {
      reply.code(403).send({ error: '仅管理员可修改体育数据源配置' });
      return;
    }
    const body = (req.body ?? {}) as Partial<{
      zhibo90BaseUrl: string;
      jrskanBaseUrl: string;
      relayUrl: string;
      relayToken: string;
      enableZhibo90: boolean;
      enableJrskan: boolean;
      enable365Scores: boolean;
    }>;
    return updateSportsConfig(body);
  });

  app.get<{ Querystring: { sport?: string; refresh?: string } }>(
    '/api/sports/schedule',
    async req => {
      const sport = toSportCategory(req.query.sport);
      const refresh = req.query.refresh === '1';
      return getSportsSchedule(sport, refresh);
    },
  );

  app.get<{ Querystring: { sport?: string } }>('/api/sports/upcoming', async req => {
    if (!getSportsConfig().enable365Scores) return { matches: [], partial: false };
    return get365UpcomingMatches(toSportCategory(req.query.sport));
  });

  app.get<{ Params: { gameId: string }; Querystring: { provider?: string } }>('/api/sports/score/:gameId', async req => {
    const config = getSportsConfig();
    if (req.query.provider === 'jrskan') {
      return { score: config.enableJrskan ? await getJrskanScoreDetail(req.params.gameId) : null };
    }
    return { score: config.enable365Scores ? await get365ScoreDetail(req.params.gameId) : null };
  });

  app.post('/api/sports/ingest-html', async (req, reply) => {
    const body = (req.body ?? {}) as { sport?: string; html?: string; via?: string };
    const html = typeof body.html === 'string' ? body.html : '';
    if (!html || html.length > 2 * 1024 * 1024) {
      reply.code(400).send({ error: '无效的 HTML 载荷' });
      return;
    }
    const sport = toSportCategory(body.sport);
    const via = body.via === 'relay' ? 'relay' : 'extension';
    return ingestClientZhibo90Html(sport, html, via, !memberId());
  });

  app.get<{ Params: { id: string }; Querystring: { sport?: string; refresh?: string } }>(
    '/api/sports/match/:id',
    async (req, reply) => {
      const id = decodeURIComponent(req.params.id);
      const sport = toSportCategory(req.query.sport);
      const refresh = req.query.refresh === '1';
      const match = await getSportsMatchById(id, sport, refresh);
      if (!match) {
        reply.code(404).send({ error: '未找到该场次，可能已过期或赛程尚未同步' });
        return;
      }
      return { match };
    },
  );

  app.get<{ Querystring: { provider?: string; id?: string } }>(
    '/api/sports/resolve-link',
    async (req, reply) => {
      const rawId = String(req.query.id || '').trim();
      const provider =
        String(req.query.provider || '90zhibo').trim().toLowerCase() === 'jrskan'
          ? 'jrskan'
          : '90zhibo';
      if (!rawId) {
        reply.code(400).send({ error: '缺少信号 id 参数' });
        return;
      }
      if (provider === 'jrskan' && !validateJrskanSteamId(rawId)) {
        reply.code(400).send({ error: '无效的 JRS 场次 id 参数' });
        return;
      }
      return resolveSportsExternalLink(rawId, provider);
    },
  );

  app.get<{ Querystring: { provider?: string; id?: string } }>(
    '/api/sports/go',
    async (req, reply) => {
      const rawId = String(req.query.id || '').trim();
      const provider =
        String(req.query.provider || '90zhibo').trim().toLowerCase() === 'jrskan'
          ? 'jrskan'
          : '90zhibo';
      if (!rawId) {
        reply.code(400).send({ error: '缺少信号 id 参数' });
        return;
      }
      if (provider === 'jrskan' && !validateJrskanSteamId(rawId)) {
        reply.code(400).send({ error: '无效的 JRS 场次 id 参数' });
        return;
      }
      const res = await resolveSportsExternalLink(rawId, provider);
      reply.redirect(res.url || res.fallbackUrl);
    },
  );

  app.get<{ Querystring: { id?: string; force?: string } }>(
    '/api/sports/jrskan/channels',
    async (req, reply) => {
      const rawId = String(req.query.id || '').trim();
      if (!validateJrskanSteamId(rawId)) {
        reply.code(400).send({
          ok: false,
          steamId: rawId,
          channels: [],
          error: '无效的 JRS 场次 id 参数',
        });
        return;
      }
      const force = req.query.force === '1' || req.query.force === 'true';
      return getJrskanChannels(rawId, getSportsConfig(), force);
    },
  );

  app.post('/api/sports/jrskan/resolve', async (req, reply) => {
    const body = (req.body ?? {}) as {
      steamId?: string;
      playPath?: string;
      force?: boolean;
    };
    const steamId = typeof body.steamId === 'string' ? body.steamId.trim() : '';
    const playPath = typeof body.playPath === 'string' ? body.playPath.trim() : '';
    if (!validateJrskanSteamId(steamId) || !validateJrskanPlayPath(playPath)) {
      reply.code(400).send({
        ok: false,
        steamId,
        playPath,
        error: '缺少或无效的 JRS 信号解析参数',
      });
      return;
    }
    return resolveJrskanStream(steamId, playPath, getSportsConfig(), Boolean(body.force));
  });

  app.post('/api/sports/wikisport/streams', async (req, reply) => {
    const body = (req.body ?? {}) as {
      apiUrl?: string;
      token?: string;
      cc?: string;
      sf?: boolean;
    };
    if (typeof body.apiUrl !== 'string' || typeof body.token !== 'string' || !body.token.trim()) {
      reply.code(400).send({ ok: false, streams: [], error: '缺少 wikisport 解析参数' });
      return;
    }
    return fetchWikisportStreams({
      apiUrl: body.apiUrl,
      token: body.token,
      cc: typeof body.cc === 'string' ? body.cc : '',
      sf: body.sf !== false,
    });
  });

  app.get<{ Querystring: { id?: string } }>('/api/sports/wikisport/cached', async req => {
    const rawId = String(req.query.id || '').trim();
    if (!rawId) return { hit: false };
    const hit = getCachedWikisportSignal(rawId);
    if (!hit) return { hit: false };
    return {
      hit: true,
      urls: hit.urls,
      expires: hit.expires,
      browseUrl: hit.browseUrl,
      title: hit.title,
      channel: hit.channel,
    };
  });

  app.post('/api/sports/wikisport/cache', async req => {
    const body = (req.body ?? {}) as {
      rawId?: string;
      urls?: string[];
      expires?: number;
      browseUrl?: string;
      title?: string;
      invalidate?: boolean;
    };
    const rawId = typeof body.rawId === 'string' ? body.rawId.trim() : '';
    if (!rawId) return { ok: false };
    if (body.invalidate) {
      invalidateCachedWikisportSignal(rawId);
      return { ok: true };
    }
    if (Array.isArray(body.urls) && body.urls.length > 0) {
      setCachedWikisportSignal(rawId, {
        urls: body.urls,
        expires: typeof body.expires === 'number' ? body.expires : undefined,
        browseUrl: typeof body.browseUrl === 'string' ? body.browseUrl : undefined,
        title: typeof body.title === 'string' ? body.title : undefined,
      });
    }
    return { ok: true };
  });

  app.post('/api/sports/wikisport/resolve', async (req, reply) => {
    const body = (req.body ?? {}) as {
      playUrl?: string;
      rawId?: string;
      browseUrl?: string;
      title?: string;
    };
    if (typeof body.playUrl !== 'string' || !body.playUrl.trim()) {
      reply.code(400).send({ ok: false, urls: [], error: '缺少 wikisport 播放地址' });
      return;
    }
    return resolveWikisportPlayUrl(body.playUrl, {
      rawId: typeof body.rawId === 'string' ? body.rawId : undefined,
      browseUrl: typeof body.browseUrl === 'string' ? body.browseUrl : undefined,
      title: typeof body.title === 'string' ? body.title : undefined,
    });
  });

  app.get<{ Querystring: { q?: string } }>('/api/sports/rooms', async req => {
    const q = String(req.query.q || '').trim();
    if (!q) return { items: [], errors: {} };
    return searchLiveRooms(q, 'all', 1);
  });
}
