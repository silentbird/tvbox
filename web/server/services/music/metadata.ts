import type {
  MusicAlbumDetail,
  MusicAlbumSummary,
  MusicArtistDetail,
  MusicArtistRef,
  MusicArtistSummary,
  MusicChartDetail,
  MusicChartSummary,
  MusicLyricLine,
  MusicLyricsResult,
  MusicPlatform,
  MusicSearchResponse,
  MusicSearchType,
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

export function qqSingerAvatar(singerMid?: string | null, size = 500): string | null {
  if (!singerMid || !singerMid.trim()) return null;
  return `https://y.gtimg.cn/music/photo_new/T001R${size}x${size}M000${singerMid.trim()}.jpg`;
}

function normalizeImageUrl(raw?: string | null, neteaseParam?: string): string | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  const httpsUrl = s.replace(/^http:\/\//i, 'https://');
  if (neteaseParam && /music\.126\.net/i.test(httpsUrl) && !httpsUrl.includes('?param=')) {
    return `${httpsUrl}?param=${neteaseParam}`;
  }
  return httpsUrl;
}

function formatPublishDate(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === '0000-00-00') return undefined;
    return trimmed.slice(0, 10);
  }
  const num = Number(raw);
  if (Number.isFinite(num) && num > 100_000_000) {
    const ms = num > 1e11 ? num : num * 1000;
    const d = new Date(ms + 8 * 3600_000);
    if (!Number.isNaN(d.getTime())) {
      const y = d.getUTCFullYear();
      const m = String(d.getUTCMonth() + 1).padStart(2, '0');
      const day = String(d.getUTCDate()).padStart(2, '0');
      if (y > 1900) return `${y}-${m}-${day}`;
    }
  }
  return undefined;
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
  const artists: MusicArtistRef[] = singerArr
    .map(s => {
      const rec = (s || {}) as Record<string, unknown>;
      const artistName = decodeHtmlEntities(String(rec.name || '').trim());
      if (!artistName) return null;
      const singerMid = String(rec.mid || '').trim();
      const singerId = rec.id ? String(rec.id) : undefined;
      return {
        name: artistName,
        id: singerMid || singerId,
        mid: singerMid || undefined,
        platform: 'tx' as const,
      };
    })
    .filter((a): a is NonNullable<typeof a> => Boolean(a));
  const singers = artists.map(a => a.name);
  if (!name || isPodcastLike(name, singers)) return null;
  const album = (item.album || {}) as Record<string, unknown>;
  const albumMid = String(album.mid || '').trim();
  const albumId = Number(album.id) || undefined;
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
    artists: artists.length > 0 ? artists : undefined,
    album: decodeHtmlEntities(String(album.name || '').trim()),
    albumMid: albumMid || undefined,
    albumId,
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
  const artists: MusicArtistRef[] = singerArr
    .map(s => {
      const rec = (s || {}) as Record<string, unknown>;
      const artistName = decodeHtmlEntities(String(rec.name || '').trim());
      if (!artistName) return null;
      const singerMid = String(rec.mid || '').trim();
      const singerId = rec.id ? String(rec.id) : undefined;
      return {
        name: artistName,
        id: singerMid || singerId,
        mid: singerMid || undefined,
        platform: 'tx' as const,
      };
    })
    .filter((a): a is NonNullable<typeof a> => Boolean(a));
  const singers = artists.map(a => a.name);
  const albumMid = String(item.albummid || '').trim();
  const albumId = Number(item.albumid) || undefined;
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
    artists: artists.length > 0 ? artists : undefined,
    album: decodeHtmlEntities(String(item.albumname || '').trim()),
    albumMid: albumMid || undefined,
    albumId,
    cover: qqAlbumCover(albumMid),
    durationSec: Math.max(0, Math.round(Number(item.interval) || 0)),
    year,
  };
}

function parseNeteaseSong(row: Record<string, unknown>): MusicTrack | null {
  const id = String(row.id || '').trim();
  const title = String(row.name || '').trim();
  if (!id || !title) return null;
  const rawArtists = Array.isArray(row.ar)
    ? row.ar
    : Array.isArray(row.artists)
      ? row.artists
      : [];
  const artists: MusicArtistRef[] = rawArtists
    .map(a => {
      const rec = (a || {}) as Record<string, unknown>;
      const artistName = String(rec.name || '').trim();
      if (!artistName) return null;
      const artistId = rec.id ? String(rec.id) : undefined;
      return {
        name: artistName,
        id: artistId,
        platform: 'wy' as const,
      };
    })
    .filter((a): a is NonNullable<typeof a> => Boolean(a));
  const al = ((row.al || row.album || {}) as Record<string, unknown>);
  const picUrl = String(al.picUrl || '').trim();
  const albumId = al.id ? String(al.id) : undefined;
  const dt = Number(row.dt ?? row.duration) || 0;
  const publishTime = Number(row.publishTime ?? al.publishTime) || 0;
  const pubDate = formatPublishDate(publishTime);
  const year = pubDate ? Number(pubDate.slice(0, 4)) : undefined;
  return {
    id: `wy:${id}`,
    platform: 'wy',
    songmid: id,
    songId: Number(id) || id,
    title,
    artist: artists.map(a => a.name).join(' / '),
    artists: artists.length > 0 ? artists : undefined,
    album: String(al.name || '').trim(),
    albumId,
    cover: normalizeImageUrl(picUrl, '500y500'),
    durationSec: Math.max(0, Math.round(dt / 1000)),
    year: year && year > 1900 ? year : undefined,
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
  const tracks = songs
    .map(row => parseNeteaseSong(row as Record<string, unknown>))
    .filter((t): t is MusicTrack => Boolean(t));
  return setCached(cacheKey, tracks, 120_000);
}

export async function searchQqArtists(
  keyword: string,
  page = 1,
  limit = 20,
): Promise<MusicArtistSummary[]> {
  const cacheKey = `search:artist:tx:${keyword}:${page}:${limit}`;
  const hit = getCached<MusicArtistSummary[]>(cacheKey);
  if (hit) return hit;

  const data = await qqMusicu(
    'music.search.SearchCgiService',
    'DoSearchForQQMusicDesktop',
    {
      search_type: 1,
      query: keyword,
      page_num: page,
      num_per_page: Math.min(limit, 30),
      highlight: 0,
      grp: 1,
    },
    true,
  );
  const body = (data.body || {}) as Record<string, unknown>;
  const singer = (body.singer || {}) as Record<string, unknown>;
  const list = Array.isArray(singer.list) ? singer.list : [];
  const artists: MusicArtistSummary[] = [];
  for (const row of list) {
    const r = row as Record<string, unknown>;
    const mid = String(r.singerMID || '').trim();
    const name = decodeHtmlEntities(String(r.singerName || '').trim());
    if (!mid || !name || PODCAST_SINGERS.has(name)) continue;
    const rawPic = String(r.singerPic || '').trim();
    const avatar =
      qqSingerAvatar(mid, 500) ||
      normalizeImageUrl(rawPic.replace(/T001R\d+x\d+/i, 'T001R500x500'));
    artists.push({
      id: `tx:${mid}`,
      platform: 'tx',
      artistId: mid,
      name,
      avatar,
      songCount: Number(r.songNum) || undefined,
      albumCount: Number(r.albumNum) || undefined,
    });
  }
  return setCached(cacheKey, artists, 120_000);
}

export async function searchNeteaseArtists(
  keyword: string,
  page = 1,
  limit = 20,
): Promise<MusicArtistSummary[]> {
  const cacheKey = `search:artist:wy:${keyword}:${page}:${limit}`;
  const hit = getCached<MusicArtistSummary[]>(cacheKey);
  if (hit) return hit;

  const offset = (Math.max(1, page) - 1) * limit;
  const url = `https://music.163.com/api/cloudsearch/pc?s=${encodeURIComponent(keyword)}&type=100&limit=${Math.min(limit, 30)}&offset=${offset}`;
  const json = (await fetchJson(url, {
    method: 'POST',
    headers: {
      ...NETEASE_HEADERS,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
  })) as Record<string, unknown>;
  const result = (json.result || {}) as Record<string, unknown>;
  const list = Array.isArray(result.artists) ? result.artists : [];
  const artists: MusicArtistSummary[] = [];
  for (const row of list) {
    const r = row as Record<string, unknown>;
    const id = String(r.id || '').trim();
    const name = String(r.name || '').trim();
    if (!id || !name) continue;
    const aliasArr = Array.isArray(r.alias)
      ? r.alias.map(a => String(a || '').trim()).filter(Boolean)
      : [];
    const picUrl = String(r.picUrl || r.img1v1Url || '').trim();
    const avatar = picUrl.includes('5639395138885805')
      ? null
      : normalizeImageUrl(picUrl, '500y500');
    artists.push({
      id: `wy:${id}`,
      platform: 'wy',
      artistId: id,
      name,
      alias: aliasArr.length > 0 ? aliasArr.join(' / ') : undefined,
      avatar,
      songCount: Number(r.musicSize) || undefined,
      albumCount: Number(r.albumSize) || undefined,
    });
  }
  return setCached(cacheKey, artists, 120_000);
}

export async function searchQqAlbums(
  keyword: string,
  page = 1,
  limit = 20,
): Promise<MusicAlbumSummary[]> {
  const cacheKey = `search:album:tx:${keyword}:${page}:${limit}`;
  const hit = getCached<MusicAlbumSummary[]>(cacheKey);
  if (hit) return hit;

  const data = await qqMusicu(
    'music.search.SearchCgiService',
    'DoSearchForQQMusicDesktop',
    {
      search_type: 2,
      query: keyword,
      page_num: page,
      num_per_page: Math.min(limit, 30),
      highlight: 0,
      grp: 1,
    },
    true,
  );
  const body = (data.body || {}) as Record<string, unknown>;
  const album = (body.album || {}) as Record<string, unknown>;
  const list = Array.isArray(album.list) ? album.list : [];
  const albums: MusicAlbumSummary[] = [];
  for (const row of list) {
    const r = row as Record<string, unknown>;
    const albumMid = String(r.albumMID || '').trim();
    const title = decodeHtmlEntities(String(r.albumName || '').trim());
    if (!albumMid || !title) continue;
    const singerList = Array.isArray(r.singer_list) ? r.singer_list : [];
    const artists: MusicArtistRef[] = singerList
      .map(s => {
        const rec = (s || {}) as Record<string, unknown>;
        const n = decodeHtmlEntities(String(rec.name || '').trim());
        if (!n) return null;
        const m = String(rec.mid || '').trim();
        return { name: n, id: m || undefined, mid: m || undefined, platform: 'tx' as const };
      })
      .filter((a): a is NonNullable<typeof a> => Boolean(a));
    if (artists.length === 0) {
      const fallbackName = decodeHtmlEntities(String(r.singerName || '').trim());
      const fallbackMid = String(r.singerMID || '').trim();
      if (fallbackName) {
        artists.push({
          name: fallbackName,
          id: fallbackMid || undefined,
          mid: fallbackMid || undefined,
          platform: 'tx',
        });
      }
    }
    albums.push({
      id: `tx:${albumMid}`,
      platform: 'tx',
      albumId: albumMid,
      title,
      artist: artists.map(a => a.name).join(' / '),
      artists: artists.length > 0 ? artists : undefined,
      cover: qqAlbumCover(albumMid, 500) || normalizeImageUrl(String(r.albumPic || '')),
      publishDate: formatPublishDate(r.publicTime),
      songCount: Number(r.song_count) || undefined,
    });
  }
  return setCached(cacheKey, albums, 120_000);
}

export async function searchNeteaseAlbums(
  keyword: string,
  page = 1,
  limit = 20,
): Promise<MusicAlbumSummary[]> {
  const cacheKey = `search:album:wy:${keyword}:${page}:${limit}`;
  const hit = getCached<MusicAlbumSummary[]>(cacheKey);
  if (hit) return hit;

  const offset = (Math.max(1, page) - 1) * limit;
  const url = `https://music.163.com/api/cloudsearch/pc?s=${encodeURIComponent(keyword)}&type=10&limit=${Math.min(limit, 30)}&offset=${offset}`;
  const json = (await fetchJson(url, {
    method: 'POST',
    headers: {
      ...NETEASE_HEADERS,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
  })) as Record<string, unknown>;
  const result = (json.result || {}) as Record<string, unknown>;
  const list = Array.isArray(result.albums) ? result.albums : [];
  const albums: MusicAlbumSummary[] = [];
  for (const row of list) {
    const r = row as Record<string, unknown>;
    const albumId = String(r.id || '').trim();
    const title = String(r.name || '').trim();
    if (!albumId || !title) continue;
    const rawArtists = Array.isArray(r.artists)
      ? r.artists
      : r.artist
        ? [r.artist]
        : [];
    const artists: MusicArtistRef[] = rawArtists
      .map(a => {
        const rec = (a || {}) as Record<string, unknown>;
        const n = String(rec.name || '').trim();
        if (!n) return null;
        return { name: n, id: rec.id ? String(rec.id) : undefined, platform: 'wy' as const };
      })
      .filter((a): a is NonNullable<typeof a> => Boolean(a));
    albums.push({
      id: `wy:${albumId}`,
      platform: 'wy',
      albumId,
      title,
      artist: artists.map(a => a.name).join(' / '),
      artists: artists.length > 0 ? artists : undefined,
      cover: normalizeImageUrl(String(r.picUrl || ''), '500y500'),
      publishDate: formatPublishDate(r.publishTime),
      songCount: Number(r.size) || undefined,
      albumType: String(r.type || '').trim() || undefined,
    });
  }
  return setCached(cacheKey, albums, 120_000);
}

export async function searchMusicArtists(
  keyword: string,
  platform: MusicPlatform | 'all' = 'all',
  page = 1,
  limit = 20,
): Promise<MusicArtistSummary[]> {
  const q = keyword.trim();
  if (!q) return [];
  if (platform === 'tx') return searchQqArtists(q, page, limit);
  if (platform === 'wy') return searchNeteaseArtists(q, page, limit);

  const [qqRes, wyRes] = await Promise.allSettled([
    searchQqArtists(q, page, limit),
    searchNeteaseArtists(q, page, Math.min(limit, 15)),
  ]);
  const primary = qqRes.status === 'fulfilled' ? qqRes.value : [];
  const secondary = wyRes.status === 'fulfilled' ? wyRes.value : [];
  const seen = new Set(primary.map(a => normKey(a.name)));
  const merged = [...primary];
  for (const a of secondary) {
    const k = normKey(a.name);
    if (k && !seen.has(k)) {
      seen.add(k);
      merged.push(a);
    }
  }
  return merged.slice(0, limit);
}

export async function searchMusicAlbums(
  keyword: string,
  platform: MusicPlatform | 'all' = 'all',
  page = 1,
  limit = 20,
): Promise<MusicAlbumSummary[]> {
  const q = keyword.trim();
  if (!q) return [];
  if (platform === 'tx') return searchQqAlbums(q, page, limit);
  if (platform === 'wy') return searchNeteaseAlbums(q, page, limit);

  const [qqRes, wyRes] = await Promise.allSettled([
    searchQqAlbums(q, page, limit),
    searchNeteaseAlbums(q, page, Math.min(limit, 15)),
  ]);
  const primary = qqRes.status === 'fulfilled' ? qqRes.value : [];
  const secondary = wyRes.status === 'fulfilled' ? wyRes.value : [];
  const seen = new Set(
    primary.map(a => `${normKey(a.title)}|${normKey(a.artist.split(' / ')[0] || '')}`),
  );
  const merged = [...primary];
  for (const a of secondary) {
    const k = `${normKey(a.title)}|${normKey(a.artist.split(' / ')[0] || '')}`;
    if (!seen.has(k)) {
      seen.add(k);
      merged.push(a);
    }
  }
  return merged.slice(0, limit);
}

export async function searchMusic(
  keyword: string,
  platform: MusicPlatform | 'all' = 'all',
  type: MusicSearchType = 'all',
  page = 1,
): Promise<MusicSearchResponse> {
  const q = keyword.trim();
  if (!q) {
    return { query: '', platform, type, page, tracks: [], artists: [], albums: [] };
  }
  if (type === 'song') {
    const tracks = await searchMusicTracks(q, platform, page);
    return { query: q, platform, type, page, tracks, artists: [], albums: [] };
  }
  if (type === 'artist') {
    const artists = await searchMusicArtists(q, platform, page, 24);
    return { query: q, platform, type, page, tracks: [], artists, albums: [] };
  }
  if (type === 'album') {
    const albums = await searchMusicAlbums(q, platform, page, 24);
    return { query: q, platform, type, page, tracks: [], artists: [], albums };
  }

  // 综合搜索：并发检索单曲、歌手、专辑
  const [tracksRes, artistsRes, albumsRes] = await Promise.allSettled([
    searchMusicTracks(q, platform, page),
    searchMusicArtists(q, platform, 1, 8),
    searchMusicAlbums(q, platform, 1, 10),
  ]);
  return {
    query: q,
    platform,
    type,
    page,
    tracks: tracksRes.status === 'fulfilled' ? tracksRes.value : [],
    artists: artistsRes.status === 'fulfilled' ? artistsRes.value : [],
    albums: albumsRes.status === 'fulfilled' ? albumsRes.value : [],
  };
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

async function fetchQqPlaylistByMusicu(disstid: string): Promise<{
  name: string;
  cover: string | null;
  description: string;
  creator?: string;
  tags?: string[];
  tracks: MusicTrack[];
} | null> {
  const numId = Number(disstid);
  if (!Number.isSafeInteger(numId) || numId <= 0) return null;

  const fetchPage = async (songBegin: number, songNum: number) => {
    const json = (await fetchJson('https://u.y.qq.com/cgi-bin/musicu.fcg', {
      method: 'POST',
      headers: {
        ...QQ_HEADERS,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        comm: { ct: 24, cv: 0 },
        req_0: {
          module: 'music.srfDissInfo.aiDissInfo',
          method: 'uniform_get_Dissinfo',
          param: {
            disstid: numId,
            enc_host_uin: '',
            tag: 1,
            userinfo: 1,
            song_begin: songBegin,
            song_num: songNum,
          },
        },
      }),
    })) as Record<string, unknown>;
    const req0 = (json.req_0 || {}) as Record<string, unknown>;
    return (req0.data || {}) as Record<string, unknown>;
  };

  const first = await fetchPage(0, 500);
  const dirinfo = (first.dirinfo || {}) as Record<string, unknown>;
  const rawList: Array<Record<string, unknown>> = Array.isArray(first.songlist)
    ? (first.songlist as Array<Record<string, unknown>>)
    : [];
  const totalNum = Math.min(Number(first.total_song_num) || rawList.length, 1500);

  if (rawList.length > 0 && totalNum > rawList.length) {
    const extraOffsets: number[] = [];
    for (let offset = rawList.length; offset < totalNum; offset += 500) {
      extraOffsets.push(offset);
    }
    const extraPages = await Promise.all(
      extraOffsets.map(offset => fetchPage(offset, Math.min(500, totalNum - offset)).catch(() => null)),
    );
    for (const page of extraPages) {
      if (page && Array.isArray(page.songlist)) {
        rawList.push(...(page.songlist as Array<Record<string, unknown>>));
      }
    }
  }

  const seen = new Set<string>();
  const tracks: MusicTrack[] = [];
  for (const row of rawList) {
    const t = parseQqDesktopSong(row);
    if (t && !seen.has(t.id)) {
      seen.add(t.id);
      tracks.push(t);
    }
  }
  if (tracks.length === 0) return null;

  const creatorObj = (dirinfo.creator || {}) as Record<string, unknown>;
  const creator = decodeHtmlEntities(String(creatorObj.nick || dirinfo.host_nick || '').trim()) || undefined;
  const tagArr = Array.isArray(dirinfo.tag) ? (dirinfo.tag as Array<Record<string, unknown>>) : [];
  const tags = tagArr
    .map(t => decodeHtmlEntities(String(t?.name || '').trim()))
    .filter(Boolean);
  const cover = normalizeImageUrl(String(dirinfo.picurl || dirinfo.picurl2 || '')) || tracks[0]?.cover || null;

  return {
    name: decodeHtmlEntities(String(dirinfo.title || `QQ 歌单 #${disstid}`).trim()),
    cover,
    description: decodeHtmlEntities(String(dirinfo.desc || '').replace(/<[^>]+>/g, '').trim()),
    creator,
    tags: tags.length > 0 ? tags : undefined,
    tracks,
  };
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
  creator?: string;
  tags?: string[];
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
    // 优先走新版 musicu uniform_get_Dissinfo 接口（旧版 qzone 接口会对广场新歌单报 subcode 4000 privacy error）
    try {
      const modern = await fetchQqPlaylistByMusicu(disstid);
      if (modern && modern.tracks.length > 0) {
        return {
          name: input.name?.trim() || modern.name,
          origin: `QQ 音乐歌单 #${disstid}`,
          cover: modern.cover,
          description: modern.description,
          creator: modern.creator,
          tags: modern.tags,
          tracks: modern.tracks,
        };
      }
    } catch {
      // 回落旧接口再试一次
    }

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
      creator: decodeHtmlEntities(String(cd.nickname || '').trim()) || undefined,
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

  const tracks = allSongs
    .map(row => parseNeteaseSong(row))
    .filter((t): t is MusicTrack => Boolean(t));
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

/** 获取 QQ 音乐歌手详情（资料 + 热门 50 首 + 专辑列表） */
export async function getQqArtistDetail(singerMid: string): Promise<MusicArtistDetail> {
  const mid = singerMid.trim();
  if (!mid) throw new Error('缺少歌手 ID');
  const cacheKey = `artist:detail:tx:${mid}`;
  const hit = getCached<MusicArtistDetail>(cacheKey);
  if (hit) return hit;

  const [infoRes, songsRes, albumsRes] = await Promise.allSettled([
    qqMusicu('music.musichallSinger.SingerInfoInter', 'GetSingerDetail', {
      singer_mids: [mid],
      ex_singer: 1,
      wiki_singer: 0,
      group_singer: 0,
      pic: 1,
      photos: 0,
    }),
    qqMusicu('music.musichallSong.SongListInter', 'GetSingerSongList', {
      singerMid: mid,
      order: 1,
      begin: 0,
      num: 50,
    }),
    qqMusicu('music.musichallAlbum.AlbumListServer', 'GetAlbumList', {
      singerMid: mid,
      order: 0,
      begin: 0,
      num: 40,
      songNumTag: 0,
      singerID: 0,
    }),
  ]);

  const infoData = infoRes.status === 'fulfilled' ? infoRes.value : {};
  const singerList = Array.isArray(infoData.singer_list) ? infoData.singer_list : [];
  const first = (singerList[0] || {}) as Record<string, unknown>;
  const basic = (first.basic_info || {}) as Record<string, unknown>;
  const ex = (first.ex_info || {}) as Record<string, unknown>;
  const picObj = (first.pic || {}) as Record<string, unknown>;

  const songsData = songsRes.status === 'fulfilled' ? songsRes.value : {};
  const rawSongList = Array.isArray(songsData.songList) ? songsData.songList : [];
  const hotTracks = rawSongList
    .map(row => parseQqDesktopSong(((row as Record<string, unknown>).songInfo || row) as Record<string, unknown>))
    .filter((t): t is MusicTrack => Boolean(t));

  const albumsData = albumsRes.status === 'fulfilled' ? albumsRes.value : {};
  const rawAlbumList = Array.isArray(albumsData.albumList) ? albumsData.albumList : [];
  const artistName =
    decodeHtmlEntities(String(basic.name || '').trim()) ||
    hotTracks[0]?.artists?.find(a => a.mid === mid)?.name ||
    hotTracks[0]?.artist.split(' / ')[0] ||
    '未知歌手';

  const albums: MusicAlbumSummary[] = [];
  for (const row of rawAlbumList) {
    const r = row as Record<string, unknown>;
    const albumMid = String(r.albumMid || r.albumMID || '').trim();
    const title = decodeHtmlEntities(String(r.albumName || '').trim());
    if (!albumMid || !title) continue;
    const singerName = decodeHtmlEntities(String(r.singerName || artistName).trim());
    albums.push({
      id: `tx:${albumMid}`,
      platform: 'tx',
      albumId: albumMid,
      title,
      artist: singerName,
      artists: [{ name: singerName, id: mid, mid, platform: 'tx' }],
      cover: qqAlbumCover(albumMid, 500),
      publishDate: formatPublishDate(r.publishDate),
      songCount: Number(r.totalNum) || undefined,
      albumType: String(r.albumType || '').trim() || undefined,
    });
  }

  if (hotTracks.length === 0 && albums.length === 0 && !basic.name) {
    throw new Error('未找到该歌手信息');
  }

  const rawPic = String(picObj.pic || '').trim();
  const avatar =
    qqSingerAvatar(mid, 500) ||
    normalizeImageUrl(rawPic.replace(/T001R\d+x\d+/i, 'T001R500x500')) ||
    hotTracks[0]?.cover ||
    null;

  const foreignName = decodeHtmlEntities(String(ex.foreign_name || '').trim());
  const bio = decodeHtmlEntities(String(ex.desc || '').trim());
  const detail: MusicArtistDetail = {
    id: `tx:${mid}`,
    platform: 'tx',
    artistId: mid,
    name: artistName,
    alias: foreignName && foreignName !== artistName ? foreignName : undefined,
    avatar,
    bio,
    songCount: Number(songsData.totalNum) || hotTracks.length || undefined,
    albumCount: Number(albumsData.total) || albums.length || undefined,
    hotTracks,
    albums,
  };
  return setCached(cacheKey, detail, 30 * 60_000);
}

/** 获取网易云歌手详情（资料 + 热门 50 首 + 专辑列表） */
export async function getNeteaseArtistDetail(artistId: string): Promise<MusicArtistDetail> {
  const id = artistId.trim();
  if (!id) throw new Error('缺少歌手 ID');
  const cacheKey = `artist:detail:wy:${id}`;
  const hit = getCached<MusicArtistDetail>(cacheKey);
  if (hit) return hit;

  const [artistRes, albumsRes] = await Promise.allSettled([
    fetchJson(`https://music.163.com/api/v1/artist/${encodeURIComponent(id)}`, {
      headers: NETEASE_HEADERS,
    }) as Promise<Record<string, unknown>>,
    fetchJson(`https://music.163.com/api/artist/albums/${encodeURIComponent(id)}?limit=40&offset=0`, {
      headers: NETEASE_HEADERS,
    }) as Promise<Record<string, unknown>>,
  ]);

  const artistJson = artistRes.status === 'fulfilled' ? artistRes.value : {};
  const artistObj = (artistJson.artist || {}) as Record<string, unknown>;
  const rawHot = Array.isArray(artistJson.hotSongs) ? artistJson.hotSongs : [];
  const hotTracks = rawHot
    .map(row => parseNeteaseSong(row as Record<string, unknown>))
    .filter((t): t is MusicTrack => Boolean(t));

  const albumsJson = albumsRes.status === 'fulfilled' ? albumsRes.value : {};
  const rawAlbums = Array.isArray(albumsJson.hotAlbums) ? albumsJson.hotAlbums : [];
  const name = String(artistObj.name || '').trim() || hotTracks[0]?.artist.split(' / ')[0] || '未知歌手';

  const albums: MusicAlbumSummary[] = [];
  for (const row of rawAlbums) {
    const r = row as Record<string, unknown>;
    const albumId = String(r.id || '').trim();
    const title = String(r.name || '').trim();
    if (!albumId || !title) continue;
    const rawArtists = Array.isArray(r.artists) ? r.artists : r.artist ? [r.artist] : [];
    const artists: MusicArtistRef[] = rawArtists
      .map(a => {
        const rec = (a || {}) as Record<string, unknown>;
        const n = String(rec.name || '').trim();
        if (!n) return null;
        return { name: n, id: rec.id ? String(rec.id) : undefined, platform: 'wy' as const };
      })
      .filter((a): a is NonNullable<typeof a> => Boolean(a));
    albums.push({
      id: `wy:${albumId}`,
      platform: 'wy',
      albumId,
      title,
      artist: artists.length > 0 ? artists.map(a => a.name).join(' / ') : name,
      artists: artists.length > 0 ? artists : [{ name, id, platform: 'wy' }],
      cover: normalizeImageUrl(String(r.picUrl || ''), '500y500'),
      publishDate: formatPublishDate(r.publishTime),
      songCount: Number(r.size) || undefined,
      albumType: String(r.type || '').trim() || undefined,
    });
  }

  if (!artistObj.name && hotTracks.length === 0 && albums.length === 0) {
    throw new Error('未找到该歌手信息');
  }

  const aliasArr = Array.isArray(artistObj.alias)
    ? artistObj.alias.map(a => String(a || '').trim()).filter(Boolean)
    : [];
  const picUrl = String(artistObj.picUrl || artistObj.img1v1Url || '').trim();
  const avatar = picUrl.includes('5639395138885805')
    ? hotTracks[0]?.cover || null
    : normalizeImageUrl(picUrl, '500y500');

  const detail: MusicArtistDetail = {
    id: `wy:${id}`,
    platform: 'wy',
    artistId: id,
    name,
    alias: aliasArr.length > 0 ? aliasArr.join(' / ') : undefined,
    avatar,
    bio: String(artistObj.briefDesc || '').trim(),
    songCount: Number(artistObj.musicSize) || hotTracks.length || undefined,
    albumCount: Number(artistObj.albumSize) || albums.length || undefined,
    hotTracks,
    albums,
  };
  return setCached(cacheKey, detail, 30 * 60_000);
}

function pickBestArtistCandidate(
  candidates: MusicArtistSummary[],
  targetName: string,
): MusicArtistSummary | null {
  if (candidates.length === 0) return null;
  const rawLower = targetName.trim().toLowerCase();
  const normTarget = normKey(targetName);
  const parenMatch = targetName.match(/[（(]([^）)]+)[）)]/);
  const altTarget = parenMatch?.[1] ? normKey(parenMatch[1]) : '';

  let best: MusicArtistSummary | null = null;
  let bestScore = -1;
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const cLower = c.name.trim().toLowerCase();
    const cNorm = normKey(c.name);
    const aliasNorm = c.alias ? normKey(c.alias) : '';
    let score = Math.max(0, 10 - i);
    if (cLower === rawLower) score += 1000;
    else if (normTarget && cNorm === normTarget) score += 800;
    else if (altTarget && (cNorm === altTarget || aliasNorm === altTarget)) score += 700;
    else if (normTarget && aliasNorm && aliasNorm.includes(normTarget)) score += 600;
    else if (normTarget && (cNorm.includes(normTarget) || normTarget.includes(cNorm))) score += 400;
    if (c.songCount) score += Math.min(100, Math.floor(c.songCount / 5));
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

/** 统一歌手详情入口：支持按 platform + id 直查，也支持仅传歌手名自动解析匹配 */
export async function getMusicArtistDetail(params: {
  platform?: MusicPlatform;
  artistId?: string;
  name?: string;
}): Promise<MusicArtistDetail> {
  const { platform, artistId, name } = params;
  const cleanId = artistId?.trim() || '';
  const cleanName = name?.trim() || '';

  if (cleanId && (platform === 'tx' || platform === 'wy')) {
    try {
      return platform === 'tx'
        ? await getQqArtistDetail(cleanId)
        : await getNeteaseArtistDetail(cleanId);
    } catch (err) {
      if (!cleanName) throw err;
    }
  }

  if (!cleanName) {
    throw new Error('请提供歌手 ID 或歌手名称');
  }

  const cacheKey = `artist:resolve:${platform || 'auto'}:${cleanName.toLowerCase()}`;
  const hit = getCached<MusicArtistDetail>(cacheKey);
  if (hit) return hit;

  // 若名称包含括号别名（如 “徐化文（四熹丸子）”），准备主名称与括号别名作为备选搜索词
  const searchTerms = [cleanName];
  const stripped = cleanName.replace(/\s*[（(][^）)]+[）)]\s*/g, '').trim();
  const inParens = cleanName.match(/[（(]([^）)]+)[）)]/)?.[1]?.trim();
  if (stripped && stripped !== cleanName) searchTerms.push(stripped);
  if (inParens && inParens !== cleanName) searchTerms.push(inParens);

  const platformsOrder: Array<'tx' | 'wy'> = platform === 'wy' ? ['wy', 'tx'] : ['tx', 'wy'];

  for (const term of searchTerms) {
    for (const p of platformsOrder) {
      try {
        const list =
          p === 'tx' ? await searchQqArtists(term, 1, 8) : await searchNeteaseArtists(term, 1, 8);
        const picked = pickBestArtistCandidate(list, cleanName);
        if (!picked) continue;
        // 避免误匹配完全无关歌手
        const pNorm = normKey(picked.name);
        const tNorm = normKey(term);
        const aNorm = picked.alias ? normKey(picked.alias) : '';
        const looksRelated =
          !tNorm ||
          pNorm === tNorm ||
          pNorm.includes(tNorm) ||
          tNorm.includes(pNorm) ||
          (aNorm && (aNorm.includes(tNorm) || tNorm.includes(aNorm)));
        if (!looksRelated && term === cleanName && searchTerms.length > 1) continue;

        const detail =
          p === 'tx'
            ? await getQqArtistDetail(picked.artistId)
            : await getNeteaseArtistDetail(picked.artistId);
        return setCached(cacheKey, detail, 30 * 60_000);
      } catch {
        // 尝试下一个平台或备选词
      }
    }
  }

  // 兜底：若小众歌手在歌手库无独立词条，则聚合其歌曲搜索结果呈现
  const fallbackTracks = await searchMusicTracks(cleanName, 'all', 1).catch(() => []);
  const normTarget = normKey(cleanName);
  const filtered = fallbackTracks.filter(t =>
    t.artist
      .split(/\s*\/\s*/)
      .some(part => {
        const pNorm = normKey(part);
        return pNorm === normTarget || pNorm.includes(normTarget) || normTarget.includes(pNorm);
      }),
  );
  const tracks = filtered.length > 0 ? filtered : fallbackTracks;
  if (tracks.length === 0) {
    throw new Error(`未找到歌手「${cleanName}」的相关内容`);
  }
  const fallbackDetail: MusicArtistDetail = {
    id: `name:${cleanName}`,
    platform: tracks[0].platform,
    artistId: cleanName,
    name: cleanName,
    avatar: tracks[0].cover ?? null,
    bio: '',
    songCount: tracks.length,
    albumCount: 0,
    hotTracks: tracks,
    albums: [],
  };
  return setCached(cacheKey, fallbackDetail, 10 * 60_000);
}

/** 获取 QQ 音乐专辑详情（信息 + 全部曲目） */
export async function getQqAlbumDetail(albumMid: string): Promise<MusicAlbumDetail> {
  const mid = albumMid.trim();
  if (!mid) throw new Error('缺少专辑 ID');
  const cacheKey = `album:detail:tx:${mid}`;
  const hit = getCached<MusicAlbumDetail>(cacheKey);
  if (hit) return hit;

  const [infoRes, songsRes] = await Promise.allSettled([
    qqMusicu('music.musichallAlbum.AlbumInfoServer', 'GetAlbumDetail', { albumMid: mid }),
    qqMusicu('music.musichallAlbum.AlbumSongList', 'GetAlbumSongList', {
      albumMid: mid,
      begin: 0,
      num: 100,
      order: 2,
    }),
  ]);

  const infoData = infoRes.status === 'fulfilled' ? infoRes.value : {};
  const basic = (infoData.basicInfo || {}) as Record<string, unknown>;
  const companyObj = (infoData.company || {}) as Record<string, unknown>;
  const singerObj = (infoData.singer || {}) as Record<string, unknown>;
  const singerList = Array.isArray(singerObj.singerList) ? singerObj.singerList : [];
  const artists: MusicArtistRef[] = singerList
    .map(s => {
      const rec = (s || {}) as Record<string, unknown>;
      const n = decodeHtmlEntities(String(rec.name || '').trim());
      if (!n) return null;
      const m = String(rec.mid || '').trim();
      return { name: n, id: m || undefined, mid: m || undefined, platform: 'tx' as const };
    })
    .filter((a): a is NonNullable<typeof a> => Boolean(a));

  const songsData = songsRes.status === 'fulfilled' ? songsRes.value : {};
  const rawSongs = Array.isArray(songsData.songList) ? songsData.songList : [];
  const tracks = rawSongs
    .map(row => parseQqDesktopSong(((row as Record<string, unknown>).songInfo || row) as Record<string, unknown>))
    .filter((t): t is MusicTrack => Boolean(t));

  const title = decodeHtmlEntities(String(basic.albumName || '').trim()) || tracks[0]?.album || '未知专辑';
  if (!basic.albumName && tracks.length === 0) {
    throw new Error('未找到该专辑信息');
  }

  const finalArtists = artists.length > 0 ? artists : tracks[0]?.artists;
  const detail: MusicAlbumDetail = {
    id: `tx:${mid}`,
    platform: 'tx',
    albumId: mid,
    title,
    artist: finalArtists?.map(a => a.name).join(' / ') || tracks[0]?.artist || '',
    artists: finalArtists,
    cover: qqAlbumCover(mid, 500) || tracks[0]?.cover || null,
    publishDate: formatPublishDate(basic.publishDate),
    description: decodeHtmlEntities(String(basic.desc || '').trim()),
    company: decodeHtmlEntities(String(companyObj.name || '').trim()) || undefined,
    albumType: String(basic.albumType || '').trim() || undefined,
    tracks,
  };
  return setCached(cacheKey, detail, 30 * 60_000);
}

/** 获取网易云专辑详情（信息 + 全部曲目） */
export async function getNeteaseAlbumDetail(albumId: string): Promise<MusicAlbumDetail> {
  const id = albumId.trim();
  if (!id) throw new Error('缺少专辑 ID');
  const cacheKey = `album:detail:wy:${id}`;
  const hit = getCached<MusicAlbumDetail>(cacheKey);
  if (hit) return hit;

  const json = (await fetchJson(`https://music.163.com/api/v1/album/${encodeURIComponent(id)}`, {
    headers: NETEASE_HEADERS,
  })) as Record<string, unknown>;
  const albumObj = (json.album || {}) as Record<string, unknown>;
  const rawSongs = Array.isArray(json.songs) ? json.songs : [];
  const tracks = rawSongs
    .map(row => parseNeteaseSong(row as Record<string, unknown>))
    .filter((t): t is MusicTrack => Boolean(t));

  const title = String(albumObj.name || '').trim() || tracks[0]?.album || '未知专辑';
  if (!albumObj.name && tracks.length === 0) {
    throw new Error('未找到该专辑信息');
  }

  const rawArtists = Array.isArray(albumObj.artists)
    ? albumObj.artists
    : albumObj.artist
      ? [albumObj.artist]
      : [];
  const artists: MusicArtistRef[] = rawArtists
    .map(a => {
      const rec = (a || {}) as Record<string, unknown>;
      const n = String(rec.name || '').trim();
      if (!n) return null;
      return { name: n, id: rec.id ? String(rec.id) : undefined, platform: 'wy' as const };
    })
    .filter((a): a is NonNullable<typeof a> => Boolean(a));

  const cover = normalizeImageUrl(String(albumObj.picUrl || ''), '500y500') || tracks[0]?.cover || null;
  const patchedTracks = tracks.map(t => (t.cover ? t : { ...t, cover }));

  const detail: MusicAlbumDetail = {
    id: `wy:${id}`,
    platform: 'wy',
    albumId: id,
    title,
    artist: artists.map(a => a.name).join(' / ') || tracks[0]?.artist || '',
    artists: artists.length > 0 ? artists : tracks[0]?.artists,
    cover,
    publishDate: formatPublishDate(albumObj.publishTime),
    description: String(albumObj.description || '').trim(),
    company: String(albumObj.company || '').trim() || undefined,
    albumType: String(albumObj.type || '').trim() || undefined,
    tracks: patchedTracks,
  };
  return setCached(cacheKey, detail, 30 * 60_000);
}

/** 统一专辑详情入口：支持按 platform + id 直查，也支持按专辑名 + 歌手名解析匹配 */
export async function getMusicAlbumDetail(params: {
  platform?: MusicPlatform;
  albumId?: string;
  title?: string;
  artist?: string;
}): Promise<MusicAlbumDetail> {
  const { platform, albumId, title, artist } = params;
  const cleanId = albumId?.trim() || '';
  const cleanTitle = title?.trim() || '';
  const cleanArtist = artist?.trim() || '';

  if (cleanId && (platform === 'tx' || platform === 'wy')) {
    try {
      return platform === 'tx'
        ? await getQqAlbumDetail(cleanId)
        : await getNeteaseAlbumDetail(cleanId);
    } catch (err) {
      if (!cleanTitle) throw err;
    }
  }

  if (!cleanTitle) {
    throw new Error('请提供专辑 ID 或专辑名称');
  }

  const cacheKey = `album:resolve:${platform || 'auto'}:${cleanTitle.toLowerCase()}:${cleanArtist.toLowerCase()}`;
  const hit = getCached<MusicAlbumDetail>(cacheKey);
  if (hit) return hit;

  const query = cleanArtist ? `${cleanTitle} ${cleanArtist.split(' / ')[0]}` : cleanTitle;
  const normTitle = normKey(cleanTitle);
  const normArtist = cleanArtist ? normKey(cleanArtist.split(' / ')[0] || cleanArtist) : '';
  const platformsOrder: Array<'tx' | 'wy'> = platform === 'wy' ? ['wy', 'tx'] : ['tx', 'wy'];

  for (const p of platformsOrder) {
    try {
      const list =
        p === 'tx' ? await searchQqAlbums(query, 1, 8) : await searchNeteaseAlbums(query, 1, 8);
      if (list.length === 0) continue;
      let picked = list[0];
      let bestScore = -1;
      for (let i = 0; i < list.length; i++) {
        const a = list[i];
        let score = Math.max(0, 10 - i);
        const aTitle = normKey(a.title);
        const aArtist = normKey(a.artist);
        if (aTitle === normTitle) score += 800;
        else if (aTitle.includes(normTitle) || normTitle.includes(aTitle)) score += 400;
        if (normArtist && (aArtist.includes(normArtist) || normArtist.includes(aArtist))) {
          score += 300;
        }
        if (score > bestScore) {
          bestScore = score;
          picked = a;
        }
      }
      const detail =
        p === 'tx'
          ? await getQqAlbumDetail(picked.albumId)
          : await getNeteaseAlbumDetail(picked.albumId);
      return setCached(cacheKey, detail, 30 * 60_000);
    } catch {
      // 尝试下一个平台
    }
  }

  throw new Error(`未找到专辑「${cleanTitle}」`);
}
