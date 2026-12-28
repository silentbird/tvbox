import { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import {
  invalidateLxSourceCache,
  probeAllMusicSources,
  resolveTrackAlternatives,
  resolveTrackAudio,
} from '../services/music/lxSandbox.js';
import {
  getMusicAlbumDetail,
  getMusicArtistDetail,
  getMusicChartDetail,
  getMusicChartsSummary,
  getTrackLyrics,
  parseExternalPlaylist,
  searchMusic,
} from '../services/music/metadata.js';
import {
  generateAiMoodRadio,
  getAiRadioStatus,
  getDailyRecommendations,
  getDiscoverPlaylistDetail,
  getDiscoverPlaylists,
  getRoamBatch,
  getSimilarTracks,
} from '../services/music/recommend.js';
import { musicStore } from '../services/music/store.js';
import type {
  MusicPlatform,
  MusicQuality,
  MusicSearchType,
  MusicSourceKind,
  MusicTrack,
} from '../services/music/types.js';

const STREAM_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function isSafeExternalAudioUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      !host ||
      host === 'localhost' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host.endsWith('.local') ||
      host.endsWith('.localhost') ||
      host.endsWith('.internal') ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function normalizePlatform(raw?: string): MusicPlatform | 'all' {
  if (raw === 'tx' || raw === 'wy' || raw === 'kw' || raw === 'bili') return raw;
  return 'all';
}

function normalizeQuality(raw?: string): MusicQuality | undefined {
  if (raw === 'hires' || raw === 'flac' || raw === '320k' || raw === '128k') return raw;
  return undefined;
}

function normalizeSearchType(raw?: string): MusicSearchType {
  if (raw === 'song' || raw === 'artist' || raw === 'album') return raw;
  return 'all';
}

export async function registerMusicRoutes(app: FastifyInstance): Promise<void> {
  // 首页聚合
  app.get('/api/music/home', async () => {
    const charts = await getMusicChartsSummary().catch(() => []);
    const sources = musicStore.getSources();
    return {
      preferredQuality: musicStore.getPreferredQuality(),
      charts,
      recent: musicStore.getRecent().slice(0, 12),
      favorites: musicStore.getFavorites().slice(0, 20),
      favoritesCount: musicStore.getFavorites().length,
      playlists: musicStore.getPlaylists().map(p => ({
        ...p,
        trackCount: p.tracks.length,
      })),
      sources,
    };
  });

  // 榜单列表 & 详情
  app.get('/api/music/charts', async () => ({
    charts: await getMusicChartsSummary(),
  }));

  app.get<{ Params: { id: string } }>('/api/music/charts/:id', async (req, reply) => {
    try {
      const id = decodeURIComponent(req.params.id);
      return await getMusicChartDetail(id);
    } catch (err) {
      reply.code(502).send({ error: err instanceof Error ? err.message : '加载榜单失败' });
    }
  });

  // 搜索（支持综合 / 单曲 / 歌手 / 专辑）
  app.get<{ Querystring: { q?: string; platform?: string; type?: string; page?: string } }>(
    '/api/music/search',
    async (req, reply) => {
      const q = String(req.query.q || '').trim();
      const platform = normalizePlatform(req.query.platform);
      const type = normalizeSearchType(req.query.type);
      const page = Math.max(1, Number.parseInt(req.query.page || '1', 10) || 1);
      if (!q) {
        return { query: '', platform, type, page, tracks: [], artists: [], albums: [] };
      }
      try {
        return await searchMusic(q, platform, type, page);
      } catch (err) {
        reply.code(502).send({ error: err instanceof Error ? err.message : '搜索失败' });
      }
    },
  );

  // 歌手详情（支持按 platform + id 直查，或仅传 name 自动匹配）
  app.get<{ Querystring: { platform?: string; id?: string; name?: string } }>(
    '/api/music/artist',
    async (req, reply) => {
      const rawPlat = req.query.platform;
      const platform: MusicPlatform | undefined =
        rawPlat === 'tx' || rawPlat === 'wy' || rawPlat === 'kw' || rawPlat === 'bili'
          ? rawPlat
          : undefined;
      const artistId = String(req.query.id || '').trim() || undefined;
      const name = String(req.query.name || '').trim() || undefined;
      if (!artistId && !name) {
        reply.code(400).send({ error: '缺少歌手 ID 或歌手名称' });
        return;
      }
      try {
        return await getMusicArtistDetail({ platform, artistId, name });
      } catch (err) {
        reply.code(502).send({ error: err instanceof Error ? err.message : '加载歌手详情失败' });
      }
    },
  );

  // 专辑详情（支持按 platform + id 直查，或按 title + artist 自动匹配）
  app.get<{ Querystring: { platform?: string; id?: string; title?: string; artist?: string } }>(
    '/api/music/album',
    async (req, reply) => {
      const rawPlat = req.query.platform;
      const platform: MusicPlatform | undefined =
        rawPlat === 'tx' || rawPlat === 'wy' || rawPlat === 'kw' || rawPlat === 'bili'
          ? rawPlat
          : undefined;
      const albumId = String(req.query.id || '').trim() || undefined;
      const title = String(req.query.title || '').trim() || undefined;
      const artist = String(req.query.artist || '').trim() || undefined;
      if (!albumId && !title) {
        reply.code(400).send({ error: '缺少专辑 ID 或专辑名称' });
        return;
      }
      try {
        return await getMusicAlbumDetail({ platform, albumId, title, artist });
      } catch (err) {
        reply.code(502).send({ error: err instanceof Error ? err.message : '加载专辑详情失败' });
      }
    },
  );

  // 解析音频直链（支持指定 sourceId 与 quality）
  app.post('/api/music/resolve', async (req, reply) => {
    const body = (req.body ?? {}) as {
      track?: MusicTrack;
      sourceId?: string;
      quality?: string;
      bypassCache?: boolean;
    };
    if (!body.track?.id) {
      reply.code(400).send({ error: '缺少曲目信息' });
      return;
    }
    try {
      const resolved = await resolveTrackAudio(body.track, {
        sourceId: body.sourceId,
        quality: normalizeQuality(body.quality),
        bypassCache: Boolean(body.bypassCache),
      });
      return resolved;
    } catch (err) {
      reply.code(502).send({ error: err instanceof Error ? err.message : '解析音频失败' });
    }
  });

  // 探测当前曲目所有可用候选音源
  app.post('/api/music/alternatives', async (req, reply) => {
    const body = (req.body ?? {}) as { track?: MusicTrack; quality?: string; refresh?: boolean };
    if (!body.track?.id) {
      reply.code(400).send({ error: '缺少曲目信息' });
      return;
    }
    const items = await resolveTrackAlternatives(body.track, {
      quality: normalizeQuality(body.quality),
      refresh: Boolean(body.refresh),
    });
    return { items };
  });

  // 流式探测当前曲目候选音源（SSE：每完成一条音源立即下发，无需等待全部超时）
  app.post('/api/music/alternatives/stream', async (req, reply) => {
    const body = (req.body ?? {}) as { track?: MusicTrack; quality?: string; refresh?: boolean };
    if (!body.track?.id) {
      reply.code(400).send({ error: '缺少曲目信息' });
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

    const controller = new AbortController();
    let closed = false;
    const onClose = () => {
      closed = true;
      controller.abort();
    };
    req.raw.on('close', onClose);
    raw.on('close', onClose);

    const sendEvent = (payload: Record<string, unknown>) => {
      if (closed || raw.writableEnded) return;
      raw.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    try {
      const total = musicStore.getEnabledSourcesOrdered().length;
      sendEvent({ type: 'start', total });
      const items = await resolveTrackAlternatives(body.track, {
        quality: normalizeQuality(body.quality),
        refresh: Boolean(body.refresh),
        signal: controller.signal,
        onItem: (item, completed, count) => {
          sendEvent({ type: 'item', item, completed, total: count });
        },
      });
      sendEvent({ type: 'done', items });
    } catch (err) {
      sendEvent({
        type: 'error',
        error: err instanceof Error ? err.message : '音源探测失败',
      });
    } finally {
      req.raw.off('close', onClose);
      raw.off('close', onClose);
      if (!raw.writableEnded) raw.end();
    }
  });

  // 同步歌词（QQ + 网易云 + LRCLIB）
  app.post('/api/music/lyrics', async (req, reply) => {
    const body = (req.body ?? {}) as { track?: MusicTrack };
    if (!body.track?.id) {
      reply.code(400).send({ error: '缺少曲目信息' });
      return;
    }
    return getTrackLyrics(body.track);
  });

  // 音频流代理（用于防盗链、http:// 混合内容升级以及纯浏览器开启 Web Audio DSP 时的同源 CORS 供给，支持 Range 206）
  app.route<{ Querystring: { url?: string; ref?: string } }>({
    method: ['GET', 'HEAD', 'OPTIONS'],
    url: '/api/music/stream',
    handler: async (req, reply) => {
      reply.header('Access-Control-Allow-Origin', '*');
      reply.header('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
      reply.header('Access-Control-Allow-Headers', 'Range, Origin, Accept, Content-Type');
      reply.header(
        'Access-Control-Expose-Headers',
        'Content-Length, Content-Range, Accept-Ranges, Content-Type, ETag',
      );
      if (req.method === 'OPTIONS') {
        reply.code(204).send();
        return;
      }
      const rawUrl = String(req.query.url || '').trim();
      if (!isSafeExternalAudioUrl(rawUrl)) {
        reply.code(400).send({ error: '非法的音频流地址' });
        return;
      }
      const headers: Record<string, string> = {
        'User-Agent': STREAM_UA,
      };
      if (req.headers.range) {
        headers.Range = String(req.headers.range);
      }
      const ref = String(req.query.ref || '').trim();
      if (ref && /^https?:\/\//i.test(ref)) {
        headers.Referer = ref;
      } else if (/bilivideo|bilibili|akamaized/i.test(rawUrl)) {
        headers.Referer = 'https://www.bilibili.com/';
      }

      try {
        const upstream = await fetch(rawUrl, {
          method: req.method,
          headers,
          redirect: 'follow',
          signal: AbortSignal.timeout(20_000),
        });
        reply.code(upstream.status);
        const passHeaders = [
          'content-type',
          'content-length',
          'content-range',
          'accept-ranges',
          'cache-control',
          'etag',
        ];
        for (const h of passHeaders) {
          const val = upstream.headers.get(h);
          if (val) reply.header(h, val);
        }
        if (!upstream.headers.get('accept-ranges')) {
          reply.header('accept-ranges', 'bytes');
        }
        if (req.method === 'HEAD' || !upstream.body) {
          reply.send();
          return;
        }
        return reply.send(Readable.fromWeb(upstream.body as never));
      } catch (err) {
        reply.code(502).send({ error: err instanceof Error ? err.message : '音频流转发失败' });
      }
    },
  });

  // 音乐库：喜欢、最近播放、自建/导入歌单
  app.get('/api/music/library', async () => ({
    preferredQuality: musicStore.getPreferredQuality(),
    favorites: musicStore.getFavorites(),
    recent: musicStore.getRecent(),
    playlists: musicStore.getPlaylists(),
  }));

  app.post('/api/music/favorites/toggle', async (req, reply) => {
    const body = (req.body ?? {}) as { track?: MusicTrack };
    if (!body.track?.id) {
      reply.code(400).send({ error: '缺少曲目信息' });
      return;
    }
    return musicStore.toggleFavorite(body.track);
  });

  app.post('/api/music/recent', async (req, reply) => {
    const body = (req.body ?? {}) as { track?: MusicTrack };
    if (!body.track?.id) {
      reply.code(400).send({ error: '缺少曲目信息' });
      return;
    }
    return { recent: musicStore.recordRecent(body.track) };
  });

  app.put('/api/music/preferences', async req => {
    const body = (req.body ?? {}) as { preferredQuality?: string };
    const preferredQuality = musicStore.setPreferredQuality(
      normalizeQuality(body.preferredQuality) ?? 'flac',
    );
    return { preferredQuality };
  });

  // 歌单 CRUD
  app.get('/api/music/playlists', async () => ({
    playlists: musicStore.getPlaylists(),
  }));

  app.post('/api/music/playlists', async (req, reply) => {
    const body = (req.body ?? {}) as {
      name?: string;
      cover?: string | null;
      origin?: string;
      description?: string;
      tracks?: MusicTrack[];
    };
    if (!body.name?.trim()) {
      reply.code(400).send({ error: '请输入歌单名称' });
      return;
    }
    return musicStore.createPlaylist({
      name: body.name,
      cover: body.cover,
      origin: body.origin,
      description: body.description,
      tracks: body.tracks,
    });
  });

  app.delete<{ Params: { id: string } }>('/api/music/playlists/:id', async (req, reply) => {
    const ok = musicStore.deletePlaylist(req.params.id);
    if (!ok) {
      reply.code(404).send({ error: '歌单不存在' });
      return;
    }
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/music/playlists/:id/tracks', async (req, reply) => {
    const body = (req.body ?? {}) as { track?: MusicTrack };
    if (!body.track?.id) {
      reply.code(400).send({ error: '缺少曲目信息' });
      return;
    }
    const pl = musicStore.addTrackToPlaylist(req.params.id, body.track);
    if (!pl) {
      reply.code(404).send({ error: '歌单不存在' });
      return;
    }
    return pl;
  });

  app.delete<{ Params: { id: string; trackId: string } }>(
    '/api/music/playlists/:id/tracks/:trackId',
    async (req, reply) => {
      const pl = musicStore.removeTrackFromPlaylist(
        req.params.id,
        decodeURIComponent(req.params.trackId),
      );
      if (!pl) {
        reply.code(404).send({ error: '歌单不存在' });
        return;
      }
      return pl;
    },
  );

  // 导入外部歌单解析预览
  app.post('/api/music/import/parse', async (req, reply) => {
    const body = (req.body ?? {}) as {
      mode?: 'link' | 'text';
      content?: string;
      name?: string;
    };
    try {
      return await parseExternalPlaylist({
        mode: body.mode === 'text' ? 'text' : 'link',
        content: String(body.content || ''),
        name: body.name,
      });
    } catch (err) {
      reply.code(400).send({ error: err instanceof Error ? err.message : '解析歌单失败' });
    }
  });

  // 音源管理 CRUD & 体检
  app.get('/api/music/sources', async () => ({
    sources: musicStore.getSources(),
    preferredQuality: musicStore.getPreferredQuality(),
  }));

  app.post('/api/music/sources', async (req, reply) => {
    const body = (req.body ?? {}) as {
      name?: string;
      kind?: MusicSourceKind;
      url?: string;
      customScript?: string;
    };
    const url = String(body.url || '').trim();
    const customScript = typeof body.customScript === 'string' ? body.customScript.trim() : '';
    if (!url && !customScript) {
      reply.code(400).send({ error: '请提供音源链接或洛雪脚本内容' });
      return;
    }
    const kind: MusicSourceKind =
      body.kind === 'meting' || body.kind === 'gd' || body.kind === 'lx'
        ? body.kind
        : /\.js(?:$|\?)/i.test(url) || Boolean(customScript)
          ? 'lx'
          : /gdstudio/i.test(url)
            ? 'gd'
            : 'meting';
    const created = musicStore.addSource({
      name: body.name,
      kind,
      url: url || `inline://${Date.now()}.js`,
      customScript: customScript || undefined,
    });
    return created;
  });

  app.patch<{ Params: { id: string } }>('/api/music/sources/:id', async (req, reply) => {
    const body = (req.body ?? {}) as { name?: string; url?: string; enabled?: boolean };
    const updated = musicStore.updateSource(req.params.id, {
      ...(typeof body.name === 'string' ? { name: body.name.trim() } : {}),
      ...(typeof body.url === 'string' ? { url: body.url.trim() } : {}),
      ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
    });
    if (!updated) {
      reply.code(404).send({ error: '音源不存在' });
      return;
    }
    if (typeof body.url === 'string') invalidateLxSourceCache(req.params.id);
    return updated;
  });

  app.put('/api/music/sources/reorder', async req => {
    const body = (req.body ?? {}) as { ids?: string[] };
    const sources = musicStore.reorderSources(Array.isArray(body.ids) ? body.ids : []);
    return { sources };
  });

  app.delete<{ Params: { id: string } }>('/api/music/sources/:id', async (req, reply) => {
    const ok = musicStore.deleteSource(req.params.id);
    if (!ok) {
      reply.code(400).send({ error: '该音源不可删除或不存在' });
      return;
    }
    invalidateLxSourceCache(req.params.id);
    return { ok: true };
  });

  app.post('/api/music/sources/reset', async () => {
    invalidateLxSourceCache();
    return { sources: musicStore.resetDefaultSources() };
  });

  app.post('/api/music/sources/probe', async () => {
    const sources = await probeAllMusicSources();
    return { sources };
  });

  // 今日推荐（基于本地收藏/历史多路召回 + 冷启动兜底）
  app.get<{ Querystring: { refresh?: string } }>('/api/music/recommend/daily', async (req, reply) => {
    try {
      const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
      return await getDailyRecommendations({ refresh });
    } catch (err) {
      reply.code(502).send({ error: err instanceof Error ? err.message : '生成今日推荐失败' });
    }
  });

  // 单曲多路相似推荐
  app.post('/api/music/recommend/similar', async (req, reply) => {
    const body = (req.body ?? {}) as {
      track?: MusicTrack;
      limit?: number;
      excludeIds?: string[];
      excludeKeys?: string[];
      bypassCache?: boolean;
    };
    if (!body.track?.id || !body.track?.title) {
      reply.code(400).send({ error: '缺少种子曲目信息' });
      return;
    }
    try {
      return await getSimilarTracks(body.track, {
        limit: body.limit,
        excludeIds: Array.isArray(body.excludeIds) ? body.excludeIds : undefined,
        excludeKeys: Array.isArray(body.excludeKeys) ? body.excludeKeys : undefined,
        bypassCache: Boolean(body.bypassCache),
      });
    } catch (err) {
      reply.code(502).send({ error: err instanceof Error ? err.message : '获取相似歌曲失败' });
    }
  });

  // 私人漫游 / 单曲漫游批次拉取
  app.post('/api/music/recommend/roam', async (req, reply) => {
    const body = (req.body ?? {}) as {
      mode?: 'taste' | 'track';
      seedTrack?: MusicTrack;
      excludeIds?: string[];
      excludeKeys?: string[];
      limit?: number;
    };
    try {
      return await getRoamBatch({
        mode: body.mode === 'track' ? 'track' : 'taste',
        seedTrack: body.seedTrack,
        excludeIds: Array.isArray(body.excludeIds) ? body.excludeIds : undefined,
        excludeKeys: Array.isArray(body.excludeKeys) ? body.excludeKeys : undefined,
        limit: body.limit,
      });
    } catch (err) {
      reply.code(502).send({ error: err instanceof Error ? err.message : '获取漫游曲目失败' });
    }
  });

  // 精选歌单发现页
  app.get<{ Querystring: { cat?: string } }>('/api/music/discover/playlists', async (req, reply) => {
    try {
      return await getDiscoverPlaylists(req.query.cat || '全部精选');
    } catch (err) {
      reply.code(502).send({ error: err instanceof Error ? err.message : '加载精选歌单失败' });
    }
  });

  app.get<{ Params: { id: string } }>('/api/music/discover/playlists/:id', async (req, reply) => {
    try {
      const id = decodeURIComponent(req.params.id);
      return await getDiscoverPlaylistDetail(id);
    } catch (err) {
      reply.code(502).send({ error: err instanceof Error ? err.message : '加载歌单详情失败' });
    }
  });

  // AI 心情电台状态与生成
  app.get('/api/music/ai-radio/status', async () => getAiRadioStatus());

  app.post('/api/music/ai-radio/generate', async (req, reply) => {
    const body = (req.body ?? {}) as {
      prompt?: string;
      useTaste?: boolean;
      count?: number;
    };
    if (!body.prompt || !body.prompt.trim()) {
      reply.code(400).send({ error: '请描述你想听的心情、场景或风格' });
      return;
    }
    try {
      return await generateAiMoodRadio({
        prompt: body.prompt,
        useTaste: body.useTaste !== false,
        count: body.count,
      });
    } catch (err) {
      reply.code(502).send({ error: err instanceof Error ? err.message : '生成 AI 心情电台失败' });
    }
  });
}
