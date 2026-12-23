import { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import {
  invalidateLxSourceCache,
  probeAllMusicSources,
  resolveTrackAlternatives,
  resolveTrackAudio,
} from '../services/music/lxSandbox.js';
import {
  getMusicChartDetail,
  getMusicChartsSummary,
  getTrackLyrics,
  parseExternalPlaylist,
  searchMusicTracks,
} from '../services/music/metadata.js';
import { musicStore } from '../services/music/store.js';
import type { MusicPlatform, MusicQuality, MusicSourceKind, MusicTrack } from '../services/music/types.js';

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
  if (raw === 'flac' || raw === '320k' || raw === '128k') return raw;
  return undefined;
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

  // 搜歌
  app.get<{ Querystring: { q?: string; platform?: string; page?: string } }>(
    '/api/music/search',
    async (req, reply) => {
      const q = String(req.query.q || '').trim();
      if (!q) return { tracks: [], query: '' };
      const platform = normalizePlatform(req.query.platform);
      const page = Math.max(1, Number.parseInt(req.query.page || '1', 10) || 1);
      try {
        const tracks = await searchMusicTracks(q, platform, page);
        return { tracks, query: q, platform, page };
      } catch (err) {
        reply.code(502).send({ error: err instanceof Error ? err.message : '搜索失败' });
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
    const body = (req.body ?? {}) as { track?: MusicTrack; quality?: string };
    if (!body.track?.id) {
      reply.code(400).send({ error: '缺少曲目信息' });
      return;
    }
    const items = await resolveTrackAlternatives(body.track, normalizeQuality(body.quality));
    return { items };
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

  // 音频流代理（仅用于 B 站 DASH Referer 防盗链或 http:// 混合内容升级，支持 Range 206）
  app.route<{ Querystring: { url?: string; ref?: string } }>({
    method: ['GET', 'HEAD'],
    url: '/api/music/stream',
    handler: async (req, reply) => {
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
}
