import type {
  MusicChartDetail,
  MusicChartSummary,
  MusicLyricLine,
  MusicLyricsResult,
  MusicPlatform,
  MusicTrack,
} from './types.js';

const QQ_HEADERS = {
  Referer: 'https://y.qq.com/',
  Origin: 'https://y.qq.com',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

const KUWO_HEADERS = {
  Referer: 'http://www.kuwo.cn/',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

const NETEASE_HEADERS = {
  Referer: 'https://music.163.com/',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

interface CacheItem<T> {
  expiresAt: number;
  value: T;
}

const memCache = new Map<string, CacheItem<unknown>>();

function getCached<T>(key: string): T | null {
  const hit = memCache.get(key);
  if (!hit) return null;
  if (hit.expiresAt < Date.now()) {
    memCache.delete(key);
    return null;
  }
  return hit.value as T;
}

function setCached<T>(key: string, value: T, ttlMs: number): T {
  if (memCache.size > 400) {
    const firstKey = memCache.keys().next().value;
    if (firstKey) memCache.delete(firstKey);
  }
  memCache.set(key, { value, expiresAt: Date.now() + ttlMs });
  return value;
}

function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#\d+|amp|quot|lt|gt|apos|nbsp);/g, (m, token: string) => {
    if (token.startsWith('#')) {
      const code = Number(token.slice(1));
      return Number.isFinite(code) && code !== 13 ? String.fromCodePoint(code) : '';
    }
    const map: Record<string, string> = {
      amp: '&',
      quot: '"',
      lt: '<',
      gt: '>',
      apos: "'",
      nbsp: ' ',
    };
    return map[token] ?? m;
  });
}

export function qqAlbumCover(albumMid?: string | null, size = 500): string | null {
  if (!albumMid || !albumMid.trim()) return null;
  return `https://y.gtimg.cn/music/photo_new/T002R${size}x${size}M000${albumMid.trim()}.jpg`;
}

async function fetchJson(
  url: string,
  options: RequestInit & { timeoutMs?: number } = {},
): Promise<unknown> {
  const { timeoutMs = 12_000, ...rest } = options;
  const res = await fetch(url, {
    ...rest,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} (${new URL(url).host})`);
  }
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`接口返回非 JSON (${new URL(url).host})`);
  }
}

async function qqMusicu(
  moduleName: string,
  method: string,
  param: Record<string, unknown>,
  useDesktopCt = false,
): Promise<Record<string, unknown>> {
  const payload = {
    comm: useDesktopCt ? { ct: 23, cv: 0 } : { ct: 24, cv: 0 },
    req: { module: moduleName, method, param },
  };
  const url = `https://u.y.qq.com/cgi-bin/musicu.fcg?data=${encodeURIComponent(JSON.stringify(payload))}`;
  const json = (await fetchJson(url, { headers: QQ_HEADERS })) as Record<string, unknown>;
  const req = json?.req as Record<string, unknown> | undefined;
  if (!req || Number(req.code) !== 0 || !req.data) {
    throw new Error(`QQ 音乐接口异常 (${req?.code ?? 'empty'})`);
  }
  return req.data as Record<string, unknown>;
}

const PODCAST_SINGERS = new Set([
  '喜马拉雅',
  '蜻蜓FM',
  '懒人听书',
  '荔枝',
  '荔枝FM',
  '酷我畅听',
  '猫耳FM',
]);

function isPodcastLike(name: string, singers: string[]): boolean {
  return (
    name.endsWith('(节目)') ||
    name.endsWith('（节目）') ||
    singers.some(s => PODCAST_SINGERS.has(s))
  );
}

function parseQqDesktopSong(item: Record<string, unknown>): MusicTrack | null {
  const mid = String(item.mid || '').trim();
  if (!mid) return null;
  const name = decodeHtmlEntities(String(item.name || '').trim());
  const singerArr = Array.isArray(item.singer) ? item.singer : [];
  const singers = singerArr
    .map(s => decodeHtmlEntities(String((s as Record<string, unknown>)?.name || '').trim()))
    .filter(Boolean);
  if (!name || isPodcastLike(name, singers)) return null;
  const album = (item.album || {}) as Record<string, unknown>;
  const albumMid = String(album.mid || '').trim();
  const file = (item.file || {}) as Record<string, unknown>;
  const mediaMid = String(file.media_mid || mid).trim();
  const timePublic = String(item.time_public || '');
  const year = Number(timePublic.slice(0, 4));
  return {
    id: `tx:${mid}`,
    platform: 'tx',
    songmid: mid,
    mediaMid,
    songId: Number(item.id) || undefined,
    title: name,
    artist: singers.join(' / '),
    album: decodeHtmlEntities(String(album.name || '').trim()),
    albumMid: albumMid || undefined,
    cover: qqAlbumCover(albumMid),
    durationSec: Math.max(0, Math.round(Number(item.interval) || 0)),
    year: year > 1900 ? year : undefined,
  };
}

function parseQqLegacySong(item: Record<string, unknown>): MusicTrack | null {
  const mid = String(item.songmid || '').trim();
  if (!mid) return null;
  const name = decodeHtmlEntities(String(item.songname || '').trim());
  const singerArr = Array.isArray(item.singer) ? item.singer : [];
  const singers = singerArr
    .map(s => decodeHtmlEntities(String((s as Record<string, unknown>)?.name || '').trim()))
    .filter(Boolean);
  const albumMid = String(item.albummid || '').trim();
  const pubtime = Number(item.pubtime) || 0;
  const year = pubtime > 0 ? new Date((pubtime + 28800) * 1000).getUTCFullYear() : undefined;
  return {
    id: `tx:${mid}`,
    platform: 'tx',
    songmid: mid,
    mediaMid: String(item.strMediaMid || mid).trim(),
    songId: Number(item.songid) || undefined,
    title: name,
    artist: singers.join(' / '),
    album: decodeHtmlEntities(String(item.albumname || '').trim()),
    albumMid: albumMid || undefined,
    cover: qqAlbumCover(albumMid),
    durationSec: Math.max(0, Math.round(Number(item.interval) || 0)),
    year,
  };
}

export async function searchQqTracks(
  keyword: string,
  page = 1,
  limit = 30,
): Promise<MusicTrack[]> {
  const cacheKey = `search:tx:${keyword}:${page}:${limit}`;
  const hit = getCached<MusicTrack[]>(cacheKey);
  if (hit) return hit;

  const searchId =
    String(Math.floor(1 + Math.random() * 9)) +
    Array.from({ length: 17 }, () => Math.floor(Math.random() * 10)).join('');
  const data = await qqMusicu(
    'music.search.SearchCgiService',
    'DoSearchForQQMusicDesktop',
    {
      search_type: 0,
      query: keyword,
      page_num: page,
      num_per_page: Math.min(limit, 50),
      highlight: 0,
      grp: 1,
      searchid: searchId,
      remoteplace: 'txt.mqq.all',
      nqc_flag: 0,
    },
    true,
  );
  const body = (data.body || {}) as Record<string, unknown>;
  const song = (body.song || {}) as Record<string, unknown>;
  const list = Array.isArray(song.list) ? song.list : [];
  const tracks = list
    .map(item => parseQqDesktopSong(item as Record<string, unknown>))
    .filter((t): t is MusicTrack => Boolean(t));
  return setCached(cacheKey, tracks, 120_000);
}

export async function searchKuwoTracks(
  keyword: string,
  page = 1,
  limit = 20,
): Promise<MusicTrack[]> {
  const cacheKey = `search:kw:${keyword}:${page}:${limit}`;
  const hit = getCached<MusicTrack[]>(cacheKey);
  if (hit) return hit;

  const url = `http://search.kuwo.cn/r.s?all=${encodeURIComponent(keyword)}&ft=music&itemset=web_2013&client=kt&pn=${Math.max(0, page - 1)}&rn=${Math.min(limit, 40)}&rformat=json&encoding=utf8`;
  const res = await fetch(url, { headers: KUWO_HEADERS, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`酷我搜索 HTTP ${res.status}`);
  const raw = await res.text();
  // 酷我返回的是单引号伪 JSON，先尝试直接解析，再降级替换
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    const fixed = raw.replace(/'/g, '"');
    parsed = JSON.parse(fixed) as Record<string, unknown>;
  }
  const abslist = Array.isArray(parsed.abslist) ? parsed.abslist : [];
  const tracks: MusicTrack[] = [];
  for (const row of abslist) {
    const r = row as Record<string, unknown>;
    const rid = String(r.MUSICRID || '').replace(/^MUSIC_/i, '').trim();
    const title = decodeHtmlEntities(String(r.SONGNAME || r.NAME || '').trim());
    if (!rid || !title) continue;
    const artist = decodeHtmlEntities(String(r.ARTIST || '').replace(/&/g, ' / ').trim());
    const album = decodeHtmlEntities(String(r.ALBUM || '').trim());
    const picRaw = String(r.web_albumpic_short || r.hts_MVPIC || '').trim();
    const cover = picRaw
      ? picRaw.startsWith('http')
        ? picRaw.replace('http://', 'https://')
        : `https://img4.kuwo.cn/star/albumcover/${picRaw.replace(/^120\//, '500/')}`
      : null;
    tracks.push({
      id: `kw:${rid}`,
      platform: 'kw',
      songmid: rid,
      songId: rid,
      title,
      artist,
      album,
      cover,
      durationSec: Math.max(0, Math.round(Number(r.DURATION) || 0)),
    });
  }
  return setCached(cacheKey, tracks, 120_000);
}

export async function searchNeteaseTracks(
  keyword: string,
  page = 1,
  limit = 25,
): Promise<MusicTrack[]> {
  const cacheKey = `search:wy:${keyword}:${page}:${limit}`;
  const hit = getCached<MusicTrack[]>(cacheKey);
  if (hit) return hit;

  const offset = (Math.max(1, page) - 1) * limit;
  const url = `https://music.163.com/api/cloudsearch/pc?s=${encodeURIComponent(keyword)}&type=1&limit=${Math.min(limit, 50)}&offset=${offset}`;
  const json = (await fetchJson(url, {
    method: 'POST',
    headers: {
      ...NETEASE_HEADERS,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
  })) as Record<string, unknown>;
  const result = (json.result || {}) as Record<string, unknown>;
  const songs = Array.isArray(result.songs) ? result.songs : [];
  const tracks: MusicTrack[] = [];
  for (const row of songs) {
    const s = row as Record<string, unknown>;
    const id = String(s.id || '').trim();
    const title = String(s.name || '').trim();
    if (!id || !title) continue;
    const ar = Array.isArray(s.ar) ? s.ar : [];
    const artist = ar.map(a => String((a as Record<string, unknown>).name || '')).filter(Boolean).join(' / ');
    const al = (s.al || {}) as Record<string, unknown>;
    const picUrl = String(al.picUrl || '').trim();
    tracks.push({
      id: `wy:${id}`,
      platform: 'wy',
      songmid: id,
      songId: Number(id) || id,
      title,
      artist,
      album: String(al.name || '').trim(),
      cover: picUrl ? `${picUrl.replace('http://', 'https://')}?param=500y500` : null,
      durationSec: Math.max(0, Math.round((Number(s.dt) || 0) / 1000)),
    });
  }
  return setCached(cacheKey, tracks, 120_000);
}

export async function searchMusicTracks(
  keyword: string,
  platform: MusicPlatform | 'all' = 'all',
  page = 1,
): Promise<MusicTrack[]> {
  const q = keyword.trim();
  if (!q) return [];
  if (platform === 'tx') return searchQqTracks(q, page, 30);
  if (platform === 'wy') return searchNeteaseTracks(q, page, 30);
  if (platform === 'kw') return searchKuwoTracks(q, page, 30);

  // 默认聚合：QQ 主结果 + 酷我/网易补全去重
  const [qqRes, kwRes] = await Promise.allSettled([
    searchQqTracks(q, page, 24),
    page === 1 ? searchKuwoTracks(q, 1, 10) : Promise.resolve([]),
  ]);
  const primary = qqRes.status === 'fulfilled' ? qqRes.value : [];
  const secondary = kwRes.status === 'fulfilled' ? kwRes.value : [];
  if (primary.length === 0 && secondary.length === 0) {
    return searchNeteaseTracks(q, page, 24).catch(() => []);
  }
  const seen = new Set(primary.map(t => `${normKey(t.title)}|${normKey(t.artist.split(' / ')[0] || '')}`));
  const merged = [...primary];
  for (const t of secondary) {
    const k = `${normKey(t.title)}|${normKey(t.artist.split(' / ')[0] || '')}`;
    if (!seen.has(k)) {
      seen.add(k);
      merged.push(t);
    }
  }
  return merged;
}

export function normKey(s: string): string {
  return s
    .toLowerCase()
    .replace(/\s*[([（【].*?[)\]）】]/g, '')
    .replace(/[^\p{L}\p{Nd}]/gu, '');
}

/** 榜单配置 */
const CHART_DEFS: Array<{
  id: string;
  title: string;
  description: string;
  source: 'qq' | 'spotify' | 'apple';
  qqTopId?: number;
  appleCountry?: string;
}> = [
  {
    id: 'qq:26',
    title: '华语热歌榜',
    description: '实时播放与收藏热度最高的华语与流行热曲，每日更新。',
    source: 'qq',
    qqTopId: 26,
  },
  {
    id: 'qq:27',
    title: '新歌榜',
    description: '近期新发行且热度蹿升最快的新歌单曲，每日更新。',
    source: 'qq',
    qqTopId: 27,
  },
  {
    id: 'qq:62',
    title: '飙升榜',
    description: '当日播放增速最快的黑马单曲排行，每日更新。',
    source: 'qq',
    qqTopId: 62,
  },
  {
    id: 'spotify:global',
    title: 'Spotify 全球周榜',
    description: '全球 Spotify 用户本周播放量最高的 50 首单曲，自动映射可播无损音源。',
    source: 'spotify',
  },
  {
    id: 'apple:us',
    title: 'Apple Music 热门',
    description: 'Apple Music 美国区当日播放量最高的热门单曲，自动映射可播无损音源。',
    source: 'apple',
    appleCountry: 'us',
  },
];

async function fetchQqToplist(topId: number, limit = 50): Promise<{
  title: string;
  updated: string;
  description: string;
  tracks: MusicTrack[];
}> {
  const cacheKey = `chart:qq:${topId}:${limit}`;
  const hit = getCached<{ title: string; updated: string; description: string; tracks: MusicTrack[] }>(cacheKey);
  if (hit) return hit;

  const url = `https://c.y.qq.com/v8/fcg-bin/fcg_v8_toplist_cp.fcg?topid=${topId}&song_begin=0&song_num=${limit}&format=json&page=detail&type=top&tpl=3`;
  const json = (await fetchJson(url, { headers: QQ_HEADERS })) as Record<string, unknown>;
  const topinfo = (json.topinfo || {}) as Record<string, unknown>;
  const songlist = Array.isArray(json.songlist) ? json.songlist : [];
  const tracks = songlist
    .map(row => parseQqLegacySong(((row as Record<string, unknown>).data || {}) as Record<string, unknown>))
    .filter((t): t is MusicTrack => Boolean(t));
  const updated = String(json.update_time || '每日');
  const out = {
    title: decodeHtmlEntities(String(topinfo.ListName || '')),
    updated: updated.length > 5 ? updated.slice(5) : updated,
    description: decodeHtmlEntities(String(topinfo.info || '').replace(/<[^>]+>/g, '')),
    tracks,
  };
  return setCached(cacheKey, out, 30 * 60_000);
}

interface WorldEntry {
  title: string;
  artist: string;
  cover: string | null;
}

async function mapWorldEntriesToTracks(entries: WorldEntry[], maxCount = 30): Promise<MusicTrack[]> {
  const slice = entries.slice(0, maxCount);
  const results: Array<MusicTrack | null> = new Array(slice.length).fill(null);
  let cursor = 0;
  const concurrency = 6;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (cursor < slice.length) {
        const idx = cursor++;
        const item = slice[idx];
        const primaryArtist = item.artist.split(/, | & | feat\. | x /i)[0]?.trim() || item.artist;
        const cleanTitle = item.title.replace(/\s*[([].*?[)\]]/g, '').trim();
        try {
          const hits = await searchQqTracks(`${cleanTitle} ${primaryArtist}`, 1, 5);
          const wantedTitle = normKey(item.title);
          const best =
            hits.find(h => normKey(h.title) === wantedTitle) ||
            hits.find(h => normKey(h.title).includes(wantedTitle) || wantedTitle.includes(normKey(h.title))) ||
            hits[0];
          if (best) {
            results[idx] = best.cover ? best : { ...best, cover: item.cover };
          }
        } catch {
          // 忽略单首失败
        }
      }
    }),
  );
  return results.filter((t): t is MusicTrack => Boolean(t));
}

async function fetchSpotifyChart(): Promise<{ updated: string; cover: string | null; entries: WorldEntry[] }> {
  const cacheKey = 'chart:spotify:raw';
  const hit = getCached<{ updated: string; cover: string | null; entries: WorldEntry[] }>(cacheKey);
  if (hit) return hit;

  const json = (await fetchJson('https://charts-spotify-com-service.spotify.com/public/v0/charts', {
    timeoutMs: 14_000,
  })) as Record<string, unknown>;
  const responses = Array.isArray(json.chartEntryViewResponses) ? json.chartEntryViewResponses : [];
  const globalChart = responses.find(r => {
    const dc = (r as Record<string, unknown>)?.displayChart as Record<string, unknown> | undefined;
    const meta = dc?.chartMetadata as Record<string, unknown> | undefined;
    return meta?.alias === 'REGIONAL_GLOBAL_WEEKLY';
  }) as Record<string, unknown> | undefined;
  if (!globalChart) throw new Error('Spotify 榜单结构不可用');
  const rawEntries = Array.isArray(globalChart.entries) ? globalChart.entries : [];
  const entries: WorldEntry[] = [];
  for (const row of rawEntries) {
    const meta = (row as Record<string, unknown>)?.trackMetadata as Record<string, unknown> | undefined;
    if (!meta) continue;
    const artists = Array.isArray(meta.artists)
      ? meta.artists.map(a => String((a as Record<string, unknown>)?.name || '')).filter(Boolean).join(', ')
      : '';
    const img = String(meta.displayImageUri || '').replace('ab67616d00001e02', 'ab67616d0000b273');
    entries.push({
      title: String(meta.trackName || ''),
      artist: artists,
      cover: img || null,
    });
  }
  const dc = (globalChart.displayChart || {}) as Record<string, unknown>;
  const dateStr = String(dc.date || '每周');
  const out = {
    updated: dateStr.length > 5 ? dateStr.slice(5) : dateStr,
    cover: entries[0]?.cover ?? null,
    entries,
  };
  return setCached(cacheKey, out, 60 * 60_000);
}

async function fetchAppleChart(country = 'us'): Promise<{ updated: string; cover: string | null; entries: WorldEntry[] }> {
  const cacheKey = `chart:apple:${country}:raw`;
  const hit = getCached<{ updated: string; cover: string | null; entries: WorldEntry[] }>(cacheKey);
  if (hit) return hit;

  const json = (await fetchJson(
    `https://rss.marketingtools.apple.com/api/v2/${country}/music/most-played/50/songs.json`,
    { timeoutMs: 14_000 },
  )) as Record<string, unknown>;
  const feed = (json.feed || {}) as Record<string, unknown>;
  const results = Array.isArray(feed.results) ? feed.results : [];
  const entries: WorldEntry[] = results.map(r => {
    const row = r as Record<string, unknown>;
    const art = String(row.artworkUrl100 || '').replace('100x100bb', '500x500bb');
    return {
      title: String(row.name || ''),
      artist: String(row.artistName || ''),
      cover: art || null,
    };
  });
  const d = new Date(String(feed.updated || ''));
  const updated = Number.isNaN(d.getTime())
    ? '每日'
    : `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const out = { updated, cover: entries[0]?.cover ?? null, entries };
  return setCached(cacheKey, out, 60 * 60_000);
}

export async function getMusicChartsSummary(): Promise<MusicChartSummary[]> {
  const cacheKey = 'charts:summary:all';
  const hit = getCached<MusicChartSummary[]>(cacheKey);
  if (hit) return hit;

  const results = await Promise.all(
    CHART_DEFS.map(async def => {
      try {
        if (def.source === 'qq' && def.qqTopId) {
          const data = await fetchQqToplist(def.qqTopId, 5);
          return {
            id: def.id,
            title: def.title,
            subtitle: `${data.updated} 更新`,
            description: def.description,
            cover: data.tracks[0]?.cover ?? null,
            source: def.source,
            trackCount: 50,
          } satisfies MusicChartSummary;
        }
        if (def.source === 'spotify') {
          const data = await fetchSpotifyChart();
          return {
            id: def.id,
            title: def.title,
            subtitle: `${data.updated} 更新`,
            description: def.description,
            cover: data.cover,
            source: def.source,
            trackCount: data.entries.length,
          } satisfies MusicChartSummary;
        }
        if (def.source === 'apple') {
          const data = await fetchAppleChart(def.appleCountry || 'us');
          return {
            id: def.id,
            title: def.title,
            subtitle: `${data.updated} 更新`,
            description: def.description,
            cover: data.cover,
            source: def.source,
            trackCount: data.entries.length,
          } satisfies MusicChartSummary;
        }
      } catch {
        // 单榜失败仍保留占位，点击时再试
      }
      return {
        id: def.id,
        title: def.title,
        subtitle: '点击加载',
        description: def.description,
        cover: null,
        source: def.source,
      } satisfies MusicChartSummary;
    }),
  );

  return setCached(cacheKey, results, 20 * 60_000);
}

export async function getMusicChartDetail(chartId: string): Promise<MusicChartDetail> {
  const cacheKey = `chart:detail:${chartId}`;
  const hit = getCached<MusicChartDetail>(cacheKey);
  if (hit) return hit;

  const def = CHART_DEFS.find(c => c.id === chartId) ?? CHART_DEFS[0];
  if (def.source === 'qq' && def.qqTopId) {
    const data = await fetchQqToplist(def.qqTopId, 50);
    return setCached(
      cacheKey,
      {
        id: def.id,
        title: def.title,
        subtitle: `${data.updated} 更新 · ${data.tracks.length} 首`,
        description: def.description,
        cover: data.tracks[0]?.cover ?? null,
        source: 'qq',
        trackCount: data.tracks.length,
        tracks: data.tracks,
      },
      30 * 60_000,
    );
  }
  if (def.source === 'spotify') {
    const raw = await fetchSpotifyChart();
    const tracks = await mapWorldEntriesToTracks(raw.entries, 30);
    return setCached(
      cacheKey,
      {
        id: def.id,
        title: def.title,
        subtitle: `${raw.updated} 更新 · ${tracks.length} 首`,
        description: def.description,
        cover: raw.cover ?? tracks[0]?.cover ?? null,
        source: 'spotify',
        trackCount: tracks.length,
        tracks,
      },
      60 * 60_000,
    );
  }
  const raw = await fetchAppleChart(def.appleCountry || 'us');
  const tracks = await mapWorldEntriesToTracks(raw.entries, 30);
  return setCached(
    cacheKey,
    {
      id: def.id,
      title: def.title,
      subtitle: `${raw.updated} 更新 · ${tracks.length} 首`,
      description: def.description,
      cover: raw.cover ?? tracks[0]?.cover ?? null,
      source: 'apple',
      trackCount: tracks.length,
      tracks,
    },
    60 * 60_000,
  );
}

/** 导入外部歌单：支持网易云歌单 URL/ID、QQ 音乐歌单 URL/ID、纯文本歌名列表 */
export async function parseExternalPlaylist(input: {
  mode: 'link' | 'text';
  content: string;
  name?: string;
}): Promise<{
  name: string;
  origin: string;
  cover: string | null;
  description: string;
  tracks: MusicTrack[];
}> {
  const raw = input.content.trim();
  if (!raw) throw new Error('请输入歌单链接、歌单 ID 或歌曲列表');

  if (input.mode === 'text') {
    const lines = raw
      .split(/\r?\n/)
      .map(l => l.replace(/^\s*\d+[.、)\s]+/, '').trim())
      .filter(Boolean)
      .slice(0, 60);
    if (lines.length === 0) throw new Error('没有识别到有效曲目行');

    const matched: Array<MusicTrack | null> = new Array(lines.length).fill(null);
    let cursor = 0;
    await Promise.all(
      Array.from({ length: 5 }, async () => {
        while (cursor < lines.length) {
          const i = cursor++;
          const line = lines[i];
          const query = line.replace(/\s*[-–—/|]\s*/g, ' ').trim();
          try {
            const hits = await searchQqTracks(query, 1, 3);
            if (hits[0]) matched[i] = hits[0];
          } catch {
            // 忽略单行失败
          }
        }
      }),
    );
    const tracks = matched.filter((t): t is MusicTrack => Boolean(t));
    if (tracks.length === 0) throw new Error('未能匹配到可播放曲目，请检查格式（歌名 - 歌手）');
    return {
      name: input.name?.trim() || `文本导入歌单（${tracks.length} 首）`,
      origin: `纯文本导入 · ${tracks.length} 首`,
      cover: tracks[0]?.cover ?? null,
      description: '通过纯文本列表自动匹配曲库元数据导入。',
      tracks,
    };
  }

  // 链接 / ID 模式
  const qqMatch =
    raw.match(/y\.qq\.com\/.*?(?:playlist|taoge|details)[/?#](?:id=)?(\d{6,15})/i) ||
    raw.match(/(?:disstid|tid)=(\d{6,15})/i);
  const wyMatch =
    raw.match(/music\.163\.com\/.*?playlist\?id=(\d{5,15})/i) ||
    raw.match(/163cn\.tv/i) ||
    (/^\d{6,15}$/.test(raw) ? [raw, raw] : null);

  if (qqMatch?.[1]) {
    const disstid = qqMatch[1];
    const url = `https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?type=1&json=1&utf8=1&onlysong=0&disstid=${disstid}&format=json`;
    const json = (await fetchJson(url, { headers: QQ_HEADERS })) as Record<string, unknown>;
    const cdlist = Array.isArray(json.cdlist) ? json.cdlist : [];
    const cd = (cdlist[0] || {}) as Record<string, unknown>;
    const songlist = Array.isArray(cd.songlist) ? cd.songlist : [];
    const tracks = songlist
      .map(s => parseQqLegacySong(s as Record<string, unknown>))
      .filter((t): t is MusicTrack => Boolean(t));
    if (tracks.length === 0) throw new Error('QQ 音乐歌单为空或未设为公开');
    const logo = String(cd.logo || '').replace('http://', 'https://');
    return {
      name: input.name?.trim() || decodeHtmlEntities(String(cd.dissname || `QQ 歌单 #${disstid}`)),
      origin: `QQ 音乐歌单 #${disstid}`,
      cover: logo || tracks[0]?.cover || null,
      description: decodeHtmlEntities(String(cd.desc || '').replace(/<[^>]+>/g, '')),
      tracks,
    };
  }

  // 解析 163cn.tv 短链重定向
  let resolvedRaw = raw;
  if (/163cn\.tv/i.test(raw)) {
    try {
      const r = await fetch(raw, { redirect: 'follow', signal: AbortSignal.timeout(8000) });
      resolvedRaw = r.url || raw;
    } catch {
      // ignore
    }
  }
  const wyId =
    resolvedRaw.match(/playlist\?id=(\d{5,15})/i)?.[1] ||
    resolvedRaw.match(/\/playlist\/(\d{5,15})/i)?.[1] ||
    (wyMatch?.[1] ?? '');

  if (!wyId) {
    throw new Error('暂无法识别该歌单链接，请粘贴网易云 / QQ 音乐公开歌单链接或纯数字歌单 ID');
  }

  const detail = (await fetchJson(
    `https://music.163.com/api/v6/playlist/detail?id=${wyId}&n=1000`,
    { headers: NETEASE_HEADERS },
  )) as Record<string, unknown>;
  const playlist = (detail.playlist || {}) as Record<string, unknown>;
  const rawTracks = Array.isArray(playlist.tracks) ? playlist.tracks : [];
  const trackIds = Array.isArray(playlist.trackIds) ? playlist.trackIds : [];

  const songMap = new Map<string, Record<string, unknown>>();
  for (const row of rawTracks) {
    const r = row as Record<string, unknown>;
    const id = String(r.id || '').trim();
    if (id) songMap.set(id, r);
  }

  // 网易云未登录时 playlist.tracks 仅返回前 10 首，需按 trackIds 分批 POST 补全全部曲目（单批 400 首，上限 2000 首）
  const orderedIds = trackIds
    .map(x => Number((x as Record<string, unknown>).id))
    .filter(id => Number.isFinite(id) && id > 0)
    .slice(0, 2000);

  if (orderedIds.length > songMap.size) {
    const missing = orderedIds.filter(id => !songMap.has(String(id)));
    const BATCH_SIZE = 400;
    const batches: number[][] = [];
    for (let i = 0; i < missing.length; i += BATCH_SIZE) {
      batches.push(missing.slice(i, i + BATCH_SIZE));
    }
    const batchResults = await Promise.allSettled(
      batches.map(async batch => {
        const cParam = JSON.stringify(batch.map(id => ({ id })));
        const more = (await fetchJson('https://music.163.com/api/v3/song/detail', {
          method: 'POST',
          headers: {
            ...NETEASE_HEADERS,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: `c=${encodeURIComponent(cParam)}`,
          timeoutMs: 15_000,
        })) as Record<string, unknown>;
        return Array.isArray(more.songs) ? (more.songs as Array<Record<string, unknown>>) : [];
      }),
    );
    for (const res of batchResults) {
      if (res.status === 'fulfilled') {
        for (const r of res.value) {
          const id = String(r.id || '').trim();
          if (id) songMap.set(id, r);
        }
      }
    }
  }

  const allSongs: Array<Record<string, unknown>> =
    orderedIds.length > 0
      ? orderedIds
          .map(id => songMap.get(String(id)))
          .filter((r): r is Record<string, unknown> => Boolean(r))
      : Array.from(songMap.values());

  const tracks: MusicTrack[] = [];
  for (const row of allSongs) {
    const id = String(row.id || '').trim();
    const title = String(row.name || '').trim();
    if (!id || !title) continue;
    const ar = Array.isArray(row.ar) ? row.ar : [];
    const artist = ar
      .map(a => String((a as Record<string, unknown>).name || ''))
      .filter(Boolean)
      .join(' / ');
    const al = (row.al || {}) as Record<string, unknown>;
    const picUrl = String(al.picUrl || '').trim();
    tracks.push({
      id: `wy:${id}`,
      platform: 'wy',
      songmid: id,
      songId: Number(id) || id,
      title,
      artist,
      album: String(al.name || '').trim(),
      cover: picUrl ? `${picUrl.replace('http://', 'https://')}?param=500y500` : null,
      durationSec: Math.max(0, Math.round((Number(row.dt) || 0) / 1000)),
    });
  }
  if (tracks.length === 0) throw new Error('网易云歌单为空或未公开');

  const coverImg = String(playlist.coverImgUrl || '').replace('http://', 'https://');
  return {
    name: input.name?.trim() || String(playlist.name || `网易云歌单 #${wyId}`),
    origin: `网易云歌单 #${wyId}`,
    cover: coverImg ? `${coverImg}?param=500y500` : tracks[0]?.cover || null,
    description: String(playlist.description || ''),
    tracks,
  };
}

/** 解析标准 LRC 文本并合并翻译 */
const LRC_TIME_RE = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?]/g;

export function parseLrc(lrc: string): MusicLyricLine[] {
  const out: MusicLyricLine[] = [];
  for (const rawLine of lrc.split(/\r?\n/)) {
    const matches = [...rawLine.matchAll(LRC_TIME_RE)];
    if (matches.length === 0) continue;
    const last = matches[matches.length - 1];
    const text = rawLine.slice((last.index ?? 0) + last[0].length).trim();
    if (!text || text === '//') continue;
    for (const m of matches) {
      const frac = m[3] ?? '';
      const ms =
        frac.length === 0
          ? 0
          : frac.length === 1
            ? Number(frac) * 100
            : frac.length === 2
              ? Number(frac) * 10
              : Number(frac.slice(0, 3));
      out.push({
        timeMs: Number(m[1]) * 60_000 + Number(m[2]) * 1000 + ms,
        text,
      });
    }
  }
  return out.sort((a, b) => a.timeMs - b.timeMs);
}

function mergeTranslation(lines: MusicLyricLine[], transLrc?: string | null): MusicLyricLine[] {
  if (!transLrc || !transLrc.includes('[')) return lines;
  const trans = parseLrc(transLrc);
  if (trans.length === 0) return lines;
  const used = new Set<number>();
  return lines.map(line => {
    let bestIdx = -1;
    let bestDiff = 1500;
    for (let i = 0; i < trans.length; i++) {
      if (used.has(i)) continue;
      const diff = Math.abs(trans[i].timeMs - line.timeMs);
      if (diff <= bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    if (bestIdx < 0 || trans[bestIdx].text === line.text) return line;
    used.add(bestIdx);
    return { ...line, translation: trans[bestIdx].text };
  });
}

async function fetchQqLyrics(songmid: string): Promise<MusicLyricsResult | null> {
  try {
    const data = await qqMusicu('music.musichallSong.PlayLyricInfo', 'GetPlayLyricInfo', {
      songMID: songmid,
      trans: 1,
      roma: 0,
      crypt: 0,
    });
    const decodeB64 = (v: unknown) =>
      typeof v === 'string' && v
        ? decodeHtmlEntities(Buffer.from(v, 'base64').toString('utf8'))
        : '';
    const lyric = decodeB64(data.lyric);
    if (!lyric.includes('[') || lyric.includes('此歌曲为没有填词的纯音乐')) return null;
    const trans = decodeB64(data.trans);
    const lines = mergeTranslation(parseLrc(lyric), trans);
    return lines.length > 0 ? { lines, source: 'qq' } : null;
  } catch {
    // 降级旧接口
    try {
      const json = (await fetchJson(
        `https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${encodeURIComponent(songmid)}&format=json&nobase64=1`,
        { headers: QQ_HEADERS },
      )) as Record<string, unknown>;
      const lyric = decodeHtmlEntities(String(json.lyric || ''));
      if (!lyric.includes('[') || lyric.includes('此歌曲为没有填词的纯音乐')) return null;
      const trans = decodeHtmlEntities(String(json.trans || ''));
      const lines = mergeTranslation(parseLrc(lyric), trans);
      return lines.length > 0 ? { lines, source: 'qq' } : null;
    } catch {
      return null;
    }
  }
}

async function fetchNeteaseLyrics(songId: string): Promise<MusicLyricsResult | null> {
  try {
    const json = (await fetchJson(
      `https://music.163.com/api/song/lyric?id=${encodeURIComponent(songId)}&lv=1&tv=1`,
      { headers: NETEASE_HEADERS },
    )) as Record<string, unknown>;
    const lrc = String(((json.lrc || {}) as Record<string, unknown>).lyric || '');
    if (!lrc.includes('[')) return null;
    const tlyric = String(((json.tlyric || {}) as Record<string, unknown>).lyric || '');
    const lines = mergeTranslation(parseLrc(lrc), tlyric);
    return lines.length > 0 ? { lines, source: 'netease' } : null;
  } catch {
    return null;
  }
}

async function fetchLrclibLyrics(
  title: string,
  artist: string,
  durationSec: number,
): Promise<MusicLyricsResult | null> {
  try {
    const params = new URLSearchParams({
      track_name: title,
      artist_name: artist.split(' / ')[0] || artist,
    });
    if (durationSec > 0) params.set('duration', String(durationSec));
    const json = (await fetchJson(`https://lrclib.net/api/get?${params.toString()}`, {
      timeoutMs: 6000,
    })) as Record<string, unknown>;
    const synced = String(json.syncedLyrics || '');
    if (!synced.includes('[')) return null;
    const lines = parseLrc(synced);
    return lines.length > 0 ? { lines, source: 'lrclib' } : null;
  } catch {
    return null;
  }
}

export async function getTrackLyrics(track: MusicTrack): Promise<MusicLyricsResult> {
  const cacheKey = `lyrics:${track.id}`;
  const hit = getCached<MusicLyricsResult>(cacheKey);
  if (hit) return hit;

  let res: MusicLyricsResult | null = null;
  if (track.platform === 'tx') {
    res = await fetchQqLyrics(track.songmid);
  } else if (track.platform === 'wy') {
    res = await fetchNeteaseLyrics(track.songmid);
  }

  // 若主平台没拿到，用歌名+歌手去 QQ 搜索匹配拿歌词，最后兜底 LRCLIB
  if (!res && track.title) {
    try {
      const qqHits = await searchQqTracks(`${track.title} ${track.artist.split(' / ')[0] || ''}`, 1, 3);
      if (qqHits[0]) {
        res = await fetchQqLyrics(qqHits[0].songmid);
      }
    } catch {
      // ignore
    }
  }
  if (!res && track.title) {
    res = await fetchLrclibLyrics(track.title, track.artist, track.durationSec);
  }

  const finalRes: MusicLyricsResult = res ?? { lines: [], source: 'none' };
  return setCached(cacheKey, finalRes, finalRes.lines.length > 0 ? 24 * 60 * 60_000 : 10 * 60_000);
}
