import crypto from 'node:crypto';
import { store } from '../store.js';
import {
  getMusicChartDetail,
  getQqArtistDetail,
  parseExternalPlaylist,
  qqAlbumCover,
  searchMusicTracks,
  searchNeteaseTracks,
  searchQqTracks,
} from './metadata.js';
import { musicStore } from './store.js';
import { profileId } from '../accounts.js';
import type {
  MusicAiRadioPreset,
  MusicAiRadioResponse,
  MusicAiRadioStatus,
  MusicArtistRef,
  MusicDailyRecommendResponse,
  MusicDiscoverPlaylistDetail,
  MusicDiscoverPlaylistsResponse,
  MusicDiscoverPlaylistSummary,
  MusicRecommendTrack,
  MusicRoamBatchResponse,
  MusicSimilarResponse,
  MusicTrack,
} from './types.js';

const QQ_HEADERS = {
  Referer: 'https://y.qq.com/',
  Origin: 'https://y.qq.com',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

const NETEASE_HEADERS = {
  Referer: 'https://music.163.com/',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

export const DISCOVER_PLAYLIST_CATEGORIES = [
  '全部精选',
  '华语',
  '欧美',
  '粤语',
  '日语',
  '韩语',
  '流行',
  '摇滚',
  '民谣',
  'R&B/Soul',
  '电子',
  '轻音乐',
  '夜晚',
  '学习',
  '运动',
  '怀旧',
  'ACG',
  '影视原声',
  '古风',
  '另类/独立',
];

export const AI_RADIO_PRESETS: MusicAiRadioPreset[] = [
  {
    id: 'late-night-code',
    label: '深夜写代码',
    subtitle: '氛围电子 / 后摇 / Lo-Fi 器乐',
    prompt: '深夜写代码或独处时听的歌，氛围感强、节奏舒缓耐听，包含后摇、Lo-Fi、合成器流行和温柔华语独立音乐',
  },
  {
    id: 'rainy-walk',
    label: '阴雨天散步',
    subtitle: '民谣 / 独立流行 / 温柔人声',
    prompt: '适合下雨天戴耳机散步听的歌，克制温柔、略带松弛感与故事感，不要太嘈杂',
  },
  {
    id: 'night-drive',
    label: '夜色兜风',
    subtitle: 'City Pop / R&B / 复古律动',
    prompt: '晚上开车在城市高架兜风听的歌，带点 City Pop、复古 R&B 和清爽鼓点律动，华语和欧美日语都行',
  },
  {
    id: 'focus-study',
    label: '专注沉浸',
    subtitle: '纯音乐 / 影视配乐 / 钢琴吉他',
    prompt: '阅读、学习或工作时听的纯音乐与影视配乐，旋律优美但不抢注意力，包含钢琴、原声吉他与轻氛围配乐',
  },
  {
    id: 'hk-retro',
    label: '港风怀旧',
    subtitle: '90s 粤语金曲 / 胶片质感',
    prompt: '90 年代到 2000 年代初的经典港风粤语与华语情歌，带点霓虹胶片氛围，兼顾经典与耐听非口水歌',
  },
  {
    id: 'rock-energy',
    label: '热血提神',
    subtitle: '华语摇滚 / 英伦 / 律动燃曲',
    prompt: '困倦时提神醒脑的摇滚和节奏感好歌，有张力、副歌畅快，包含华语摇滚、英伦摇滚和流行摇滚',
  },
  {
    id: 'jp-healing',
    label: '日系治愈',
    subtitle: '动漫原声 / 清澈吉他 / 日系流行',
    prompt: '清澈治愈的日系流行、日剧与动画原声歌曲，温暖轻快、旋律抓耳',
  },
  {
    id: 'my-taste-dig',
    label: '挖宝我的口味',
    subtitle: '基于收藏与最近常听深度延伸',
    prompt: '根据我最近常听和收藏的风格，推荐一批风格契合但我不一定听过的宝藏好歌，注意歌手多样不要扎堆',
  },
];

interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}

const recCache = new Map<string, CacheEntry<unknown>>();

function getCached<T>(key: string): T | null {
  const hit = recCache.get(key);
  if (!hit) return null;
  if (hit.expiresAt < Date.now()) {
    recCache.delete(key);
    return null;
  }
  return hit.value as T;
}

function setCached<T>(key: string, value: T, ttlMs: number): T {
  if (recCache.size > 300) {
    const first = recCache.keys().next().value;
    if (first) recCache.delete(first);
  }
  recCache.set(key, { value, expiresAt: Date.now() + ttlMs });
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

function normalizeImageUrl(raw?: string | null, neteaseParam?: string): string | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  const httpsUrl = s.replace(/^http:\/\//i, 'https://');
  if (neteaseParam && /music\.126\.net/i.test(httpsUrl) && !httpsUrl.includes('?param=')) {
    return `${httpsUrl}?param=${neteaseParam}`;
  }
  return httpsUrl;
}

async function fetchJson(
  url: string,
  options: RequestInit & { timeoutMs?: number } = {},
): Promise<unknown> {
  const { timeoutMs = 10_000, ...rest } = options;
  const res = await fetch(url, {
    ...rest,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return res.json();
}

async function qqMusicuPost(
  moduleName: string,
  method: string,
  param: Record<string, unknown>,
  timeoutMs = 8000,
): Promise<Record<string, unknown>> {
  const payload = {
    comm: { ct: 24, cv: 0 },
    req: { module: moduleName, method, param },
  };
  const json = (await fetchJson('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'POST',
    headers: { ...QQ_HEADERS, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    timeoutMs,
  })) as Record<string, unknown>;
  const req = json?.req as Record<string, unknown> | undefined;
  if (!req || Number(req.code) !== 0 || !req.data) {
    throw new Error(`QQ 接口异常 (${req?.code ?? 'empty'})`);
  }
  return req.data as Record<string, unknown>;
}

/** 归一化去重键（忽略括号版本后缀、空格与标点） */
export function normalizeTrackKey(title: string, artist: string): string {
  const cleanTitle = title
    .toLowerCase()
    .replace(/[\(（\[【][^\)）\]】]{0,30}[\)）\]】]/g, '')
    .replace(/[-—–_:：·•'"`~!@#$%^&*+=|\\/?,，.。;；\s]/g, '');
  const primaryArtist = (artist.split(/[/、,&，]/)[0] || artist)
    .toLowerCase()
    .replace(/[\s'"`·•\-_]/g, '');
  return `${cleanTitle || title.toLowerCase().trim()}::${primaryArtist}`;
}

function normalizePrimaryArtist(track: MusicTrack): string {
  const first = track.artists?.[0]?.name || track.artist.split(/[/、,&，]/)[0] || track.artist || '';
  return first.toLowerCase().replace(/\s+/g, '');
}

const JUNK_TITLE_RE =
  /(伴奏|纯伴奏|消音|铃声|\bdj\b|dj[\s·._-]*[\u4e00-\u9fa5a-z0-9]{0,10}版?|dj舞曲|remix|串烧|片段|试听|朗诵|有声书|\(节目\)|（节目）|cover\s*[:：]?|翻唱|吉他弹唱|翻弹|女声版|男声版|烟嗓版|降调|升调|0\.8x|加速版|变速版)/iu;

function isJunkCandidate(title: string, seedTitle?: string): boolean {
  if (seedTitle && JUNK_TITLE_RE.test(seedTitle)) return false;
  return JUNK_TITLE_RE.test(title);
}

function parseQqSongInfo(item: Record<string, unknown>): MusicTrack | null {
  const mid = String(item.mid || '').trim();
  if (!mid) return null;
  const name = decodeHtmlEntities(String(item.name || item.title || '').trim());
  if (!name) return null;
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
    artist: artists.map(a => a.name).join(' / '),
    artists: artists.length > 0 ? artists : undefined,
    album: decodeHtmlEntities(String(album.name || album.title || '').trim()),
    albumMid: albumMid || undefined,
    albumId,
    cover: qqAlbumCover(albumMid),
    durationSec: Math.max(0, Math.round(Number(item.interval) || 0)),
    year: year > 1900 ? year : undefined,
  };
}

function parseWySongInfo(row: Record<string, unknown>): MusicTrack | null {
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
      return {
        name: artistName,
        id: rec.id ? String(rec.id) : undefined,
        platform: 'wy' as const,
      };
    })
    .filter((a): a is NonNullable<typeof a> => Boolean(a));
  const al = (row.al || row.album || {}) as Record<string, unknown>;
  const picUrl = String(al.picUrl || '').trim();
  const dt = Number(row.dt ?? row.duration) || 0;
  return {
    id: `wy:${id}`,
    platform: 'wy',
    songmid: id,
    songId: Number(id) || id,
    title,
    artist: artists.map(a => a.name).join(' / '),
    artists: artists.length > 0 ? artists : undefined,
    album: String(al.name || '').trim(),
    albumId: al.id ? String(al.id) : undefined,
    cover: normalizeImageUrl(picUrl, '500y500'),
    durationSec: Math.max(0, Math.round(dt / 1000)),
  };
}

interface CrossSeedIds {
  qqSongId?: number;
  qqSingerMid?: string;
  wySongId?: string;
}

function artistMatches(candidateArtist: string, targetPrimaryArtist: string): boolean {
  const a = candidateArtist.toLowerCase().replace(/[\s'"`·•\-_()（）]/g, '');
  const b = targetPrimaryArtist.toLowerCase().replace(/[\s'"`·•\-_()（）]/g, '');
  if (!a || !b) return false;
  return a.includes(b) || b.includes(a);
}

/** 为任意平台曲目补全跨平台 ID（QQ songId/singerMid 与 网易云 songId），严格校验歌手防翻唱误匹配 */
async function resolveCrossSeedIds(track: MusicTrack): Promise<CrossSeedIds> {
  const cacheKey = `cross-ids:${track.id}`;
  const cached = getCached<CrossSeedIds>(cacheKey);
  if (cached) return cached;

  const out: CrossSeedIds = {};
  if (track.platform === 'tx') {
    const numId = Number(track.songId);
    if (Number.isFinite(numId) && numId > 0) out.qqSongId = numId;
    const singerMid = track.artists?.[0]?.mid || track.artists?.[0]?.id;
    if (singerMid && !/^\d+$/.test(singerMid)) out.qqSingerMid = singerMid;
  } else if (track.platform === 'wy') {
    const wyId = String(track.songmid || track.songId || '').trim();
    if (/^\d+$/.test(wyId)) out.wySongId = wyId;
  }

  const primaryArtist = (track.artists?.[0]?.name || track.artist.split(/[/、,&]/)[0] || '').trim();
  const query = `${track.title} ${primaryArtist}`.trim();
  const wantKey = normalizeTrackKey(track.title, track.artist);

  const tasks: Promise<void>[] = [];
  if (!out.qqSongId || !out.qqSingerMid) {
    tasks.push(
      searchQqTracks(query, 1, 8)
        .then(list => {
          const matched =
            list.find(t => normalizeTrackKey(t.title, t.artist) === wantKey) ||
            list.find(t => artistMatches(t.artist, primaryArtist) && !isJunkCandidate(t.title, track.title));
          if (matched) {
            if (!out.qqSongId && Number(matched.songId) > 0) out.qqSongId = Number(matched.songId);
            const sm = matched.artists?.[0]?.mid;
            if (!out.qqSingerMid && sm) out.qqSingerMid = sm;
          }
        })
        .catch(() => {}),
    );
  }
  if (!out.wySongId) {
    tasks.push(
      searchNeteaseTracks(query, 1, 8)
        .then(list => {
          const matched =
            list.find(t => normalizeTrackKey(t.title, t.artist) === wantKey && !isJunkCandidate(t.title, track.title)) ||
            list.find(t => artistMatches(t.artist, primaryArtist) && !isJunkCandidate(t.title, track.title));
          if (matched && /^\d+$/.test(matched.songmid)) {
            out.wySongId = matched.songmid;
          }
        })
        .catch(() => {}),
    );
  }
  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }

  return setCached(cacheKey, out, 6 * 3600_000);
}

/** 通道 1：QQ 音乐相似歌曲 */
async function recallQqSimilarSongs(qqSongId: number): Promise<MusicTrack[]> {
  const data = await qqMusicuPost('rcmusic.similarSongRadioServer', 'get_simsongs', {
    songid: qqSongId,
  });
  const list = Array.isArray(data.songInfoList) ? data.songInfoList : [];
  return list
    .map(row => parseQqSongInfo((row || {}) as Record<string, unknown>))
    .filter((t): t is MusicTrack => Boolean(t));
}

/** 通道 2：网易云相似歌曲 */
async function recallWySimilarSongs(wySongId: string): Promise<MusicTrack[]> {
  const json = (await fetchJson(
    `https://music.163.com/api/v1/discovery/simiSong?songid=${encodeURIComponent(wySongId)}&limit=15`,
    { headers: NETEASE_HEADERS, timeoutMs: 7000 },
  )) as Record<string, unknown>;
  const songs = Array.isArray(json.songs) ? json.songs : [];
  return songs
    .map(row => parseWySongInfo((row || {}) as Record<string, unknown>))
    .filter((t): t is MusicTrack => Boolean(t));
}

/** 通道 3：网易云「包含这首歌的歌单」实时共现协同过滤（连无版权歌曲也可召回） */
async function recallWyPlaylistCooccurrence(
  wySongId: string,
): Promise<Array<{ track: MusicTrack; coCount: number; playlistName: string }>> {
  const json = (await fetchJson(
    `https://music.163.com/api/discovery/simiPlaylist?songid=${encodeURIComponent(wySongId)}&limit=6`,
    { headers: NETEASE_HEADERS, timeoutMs: 7000 },
  )) as Record<string, unknown>;
  const rawPlaylists = Array.isArray(json.playlists) ? json.playlists : [];
  if (rawPlaylists.length === 0) return [];

  // 优先选择曲目数适中（不过于杂乱）的歌单，最多并发拉 3 个
  const picked = rawPlaylists
    .map(p => p as Record<string, unknown>)
    .filter(p => Number(p.id) > 0)
    .sort((a, b) => {
      const aCount = Number(a.trackCount) || 9999;
      const bCount = Number(b.trackCount) || 9999;
      const aIdeal = aCount >= 12 && aCount <= 300 ? 0 : 1;
      const bIdeal = bCount >= 12 && bCount <= 300 ? 0 : 1;
      if (aIdeal !== bIdeal) return aIdeal - bIdeal;
      return (Number(b.playCount) || 0) - (Number(a.playCount) || 0);
    })
    .slice(0, 3);

  const details = await Promise.allSettled(
    picked.map(async p => {
      const pid = String(p.id);
      const pname = String(p.name || '');
      const detail = (await fetchJson(
        `https://music.163.com/api/v6/playlist/detail?id=${pid}&n=40`,
        { headers: NETEASE_HEADERS, timeoutMs: 7000 },
      )) as Record<string, unknown>;
      const pl = (detail.playlist || {}) as Record<string, unknown>;
      const rawTracks = Array.isArray(pl.tracks) ? pl.tracks : [];
      const tracks = rawTracks
        .map(row => parseWySongInfo((row || {}) as Record<string, unknown>))
        .filter((t): t is MusicTrack => Boolean(t));
      return { pname, tracks };
    }),
  );

  const map = new Map<string, { track: MusicTrack; coCount: number; playlistName: string }>();
  for (const res of details) {
    if (res.status !== 'fulfilled') continue;
    const seenInThisPl = new Set<string>();
    for (const track of res.value.tracks) {
      const key = normalizeTrackKey(track.title, track.artist);
      if (seenInThisPl.has(key)) continue;
      seenInThisPl.add(key);
      const prev = map.get(key);
      if (prev) {
        prev.coCount += 1;
      } else {
        map.set(key, { track, coCount: 1, playlistName: res.value.pname });
      }
    }
  }
  return Array.from(map.values()).sort((a, b) => b.coCount - a.coCount);
}

/** 通道 4：QQ 相似歌手热门曲目 */
async function recallQqSimilarArtistTracks(qqSingerMid: string): Promise<MusicTrack[]> {
  const data = await qqMusicuPost('music.SimilarSingerSvr', 'GetSimilarSingerList', {
    singerMid: qqSingerMid,
    start: 0,
    num: 6,
  });
  const singerList = Array.isArray(data.singerlist) ? data.singerlist : [];
  const mids = singerList
    .map(s => String((s as Record<string, unknown>).singerMid || '').trim())
    .filter(Boolean)
    .slice(0, 5);
  if (mids.length === 0) return [];

  const details = await Promise.allSettled(mids.map(mid => getQqArtistDetail(mid)));
  const out: MusicTrack[] = [];
  for (const d of details) {
    if (d.status === 'fulfilled') {
      out.push(...d.value.hotTracks.slice(0, 5));
    }
  }
  return out;
}

interface ScoredCandidate {
  track: MusicTrack;
  score: number;
  channels: Set<string>;
  reason: string;
}

function addCandidate(
  pool: Map<string, ScoredCandidate>,
  track: MusicTrack,
  weight: number,
  channel: string,
  reason: string,
  excludeIds: Set<string>,
  excludeKeys: Set<string>,
  seedTitle?: string,
): void {
  if (!track.title || !track.artist) return;
  if (isJunkCandidate(track.title, seedTitle)) return;
  if (excludeIds.has(track.id)) return;
  const key = normalizeTrackKey(track.title, track.artist);
  if (excludeKeys.has(key)) return;

  const existing = pool.get(key);
  if (existing) {
    const isNewChannel = !existing.channels.has(channel);
    existing.channels.add(channel);
    existing.score += isNewChannel ? weight + 0.35 : weight * 0.25;
    // 优先保留带封面且为 QQ/网易云的高质量条目
    if ((!existing.track.cover && track.cover) || (existing.track.platform !== 'tx' && track.platform === 'tx' && track.cover)) {
      existing.track = track;
    }
    if (existing.channels.size >= 2) {
      existing.reason = seedTitle ? `多路算法推荐 · 契合《${seedTitle}》` : '多路算法一致推荐';
    }
  } else {
    pool.set(key, {
      track,
      score: weight,
      channels: new Set([channel]),
      reason,
    });
  }
}

/** 多样性重排：按分值 + 轻微抖动排序，限制同艺人出现上限，避免相邻同艺人 */
function rerankDiverse(
  candidates: ScoredCandidate[],
  limit: number,
  opts?: { maxPerArtist?: number; jitter?: number; seedArtistKey?: string; rng?: () => number },
): MusicRecommendTrack[] {
  const maxPerArtist = opts?.maxPerArtist ?? 2;
  const jitter = opts?.jitter ?? 0.14;
  const seedArtistKey = opts?.seedArtistKey;
  const rng = opts?.rng ?? Math.random;

  const sorted = candidates
    .map(c => ({
      ...c,
      sortScore: c.score + (rng() - 0.5) * jitter,
    }))
    .sort((a, b) => b.sortScore - a.sortScore);

  const picked: MusicRecommendTrack[] = [];
  const artistCounts = new Map<string, number>();
  const deferred: typeof sorted = [];

  for (const item of sorted) {
    if (picked.length >= limit) break;
    const artistKey = normalizePrimaryArtist(item.track);
    const count = artistCounts.get(artistKey) ?? 0;
    const artistCap = seedArtistKey && artistKey === seedArtistKey ? Math.min(2, maxPerArtist) : maxPerArtist;
    if (count >= artistCap) continue;

    // 避免相邻两首来自同一个歌手
    const prevArtist = picked.length > 0 ? normalizePrimaryArtist(picked[picked.length - 1]) : '';
    if (prevArtist && artistKey && prevArtist === artistKey) {
      deferred.push(item);
      continue;
    }

    artistCounts.set(artistKey, count + 1);
    picked.push({
      ...item.track,
      reason: item.reason,
      channels: Array.from(item.channels),
    });
  }

  // 把因相邻跳过但仍在上限内的曲目穿插补足
  for (const item of deferred) {
    if (picked.length >= limit) break;
    const artistKey = normalizePrimaryArtist(item.track);
    const count = artistCounts.get(artistKey) ?? 0;
    if (count >= maxPerArtist) continue;
    artistCounts.set(artistKey, count + 1);
    picked.push({
      ...item.track,
      reason: item.reason,
      channels: Array.from(item.channels),
    });
  }

  return picked;
}

/** 单曲多路相似推荐 */
export async function getSimilarTracks(
  seedTrack: MusicTrack,
  opts?: { limit?: number; excludeIds?: string[]; excludeKeys?: string[]; bypassCache?: boolean },
): Promise<MusicSimilarResponse> {
  const limit = Math.max(5, Math.min(opts?.limit ?? 20, 40));
  const excludeIds = new Set<string>([seedTrack.id, ...(opts?.excludeIds ?? [])]);
  const excludeKeys = new Set<string>([
    normalizeTrackKey(seedTrack.title, seedTrack.artist),
    ...(opts?.excludeKeys ?? []),
  ]);

  const rawCacheKey = `similar-raw:${seedTrack.id}`;
  let cachedPool = opts?.bypassCache ? null : getCached<{
    channelsUsed: string[];
    qqSimi: MusicTrack[];
    wySimi: MusicTrack[];
    wyPlCo: Array<{ track: MusicTrack; coCount: number; playlistName: string }>;
    qqSimiArtists: MusicTrack[];
    sameArtist: MusicTrack[];
  }>(rawCacheKey);

  if (!cachedPool) {
    const ids = await resolveCrossSeedIds(seedTrack);
    const channelsUsed: string[] = [];

    const [qqSimiRes, wySimiRes, wyPlCoRes, qqSimiArtistsRes, sameArtistRes] = await Promise.allSettled([
      ids.qqSongId ? recallQqSimilarSongs(ids.qqSongId) : Promise.resolve([]),
      ids.wySongId ? recallWySimilarSongs(ids.wySongId) : Promise.resolve([]),
      ids.wySongId ? recallWyPlaylistCooccurrence(ids.wySongId) : Promise.resolve([]),
      ids.qqSingerMid ? recallQqSimilarArtistTracks(ids.qqSingerMid) : Promise.resolve([]),
      ids.qqSingerMid
        ? getQqArtistDetail(ids.qqSingerMid).then(d => d.hotTracks.slice(0, 6))
        : Promise.resolve([]),
    ]);

    const qqSimi = qqSimiRes.status === 'fulfilled' ? qqSimiRes.value : [];
    const wySimi = wySimiRes.status === 'fulfilled' ? wySimiRes.value : [];
    const wyPlCo = wyPlCoRes.status === 'fulfilled' ? wyPlCoRes.value : [];
    const qqSimiArtists = qqSimiArtistsRes.status === 'fulfilled' ? qqSimiArtistsRes.value : [];
    const sameArtist = sameArtistRes.status === 'fulfilled' ? sameArtistRes.value : [];

    if (qqSimi.length > 0) channelsUsed.push('qq_simi');
    if (wySimi.length > 0) channelsUsed.push('wy_simi');
    if (wyPlCo.length > 0) channelsUsed.push('wy_playlist_cf');
    if (qqSimiArtists.length > 0) channelsUsed.push('qq_simi_singer');
    if (sameArtist.length > 0) channelsUsed.push('same_artist');

    cachedPool = setCached(
      rawCacheKey,
      { channelsUsed, qqSimi, wySimi, wyPlCo, qqSimiArtists, sameArtist },
      30 * 60_000,
    );
  }

  const pool = new Map<string, ScoredCandidate>();
  const shortTitle = seedTrack.title.slice(0, 14);

  cachedPool.qqSimi.forEach((t, idx) => {
    addCandidate(
      pool,
      t,
      1.35 - idx * 0.03,
      'qq_simi',
      `与《${shortTitle}》曲风相近`,
      excludeIds,
      excludeKeys,
      seedTrack.title,
    );
  });

  cachedPool.wySimi.forEach((t, idx) => {
    addCandidate(
      pool,
      t,
      1.35 - idx * 0.03,
      'wy_simi',
      `听《${shortTitle}》的人也常听`,
      excludeIds,
      excludeKeys,
      seedTrack.title,
    );
  });

  cachedPool.wyPlCo.forEach((entry, idx) => {
    const bonus = entry.coCount >= 2 ? 0.45 : 0;
    addCandidate(
      pool,
      entry.track,
      1.1 + bonus - idx * 0.015,
      'wy_playlist_cf',
      entry.coCount >= 2
        ? `多个歌单与《${shortTitle}》同框`
        : `歌单共现 · 与《${shortTitle}》同源`,
      excludeIds,
      excludeKeys,
      seedTrack.title,
    );
  });

  cachedPool.qqSimiArtists.forEach((t, idx) => {
    addCandidate(
      pool,
      t,
      0.92 - idx * 0.02,
      'qq_simi_singer',
      `相似歌手 · ${t.artists?.[0]?.name || t.artist}`,
      excludeIds,
      excludeKeys,
      seedTrack.title,
    );
  });

  cachedPool.sameArtist.forEach((t, idx) => {
    addCandidate(
      pool,
      t,
      0.72 - idx * 0.03,
      'same_artist',
      `同歌手精选 · ${t.artists?.[0]?.name || t.artist}`,
      excludeIds,
      excludeKeys,
      seedTrack.title,
    );
  });

  const tracks = rerankDiverse(Array.from(pool.values()), limit, {
    maxPerArtist: 2,
    jitter: 0.16,
    seedArtistKey: normalizePrimaryArtist(seedTrack),
  });

  return {
    seed: { id: seedTrack.id, title: seedTrack.title, artist: seedTrack.artist },
    tracks,
    channelsUsed: cachedPool.channelsUsed,
  };
}

function createSeededRandom(seed: string): () => number {
  const digest = crypto.createHash('sha256').update(seed).digest();
  let state = digest.readUInt32LE(0) || 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function getBeijingDateKey(nowMs = Date.now()): string {
  const now = new Date(nowMs + 8 * 3600_000);
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** 从本地收藏、最近播放、自建歌单里挑选风格分散的种子歌曲 */
function pickTasteSeeds(
  count: number,
  randomize = false,
  rng: () => number = Math.random,
): MusicTrack[] {
  const favorites = musicStore.getFavorites();
  const recent = musicStore.getRecent();
  const playlists = musicStore.getPlaylists();

  const weighted = new Map<string, { track: MusicTrack; weight: number }>();
  const add = (t: MusicTrack, w: number) => {
    if (!t?.id || !t.title || !t.artist) return;
    const key = normalizeTrackKey(t.title, t.artist);
    const prev = weighted.get(key);
    if (prev) prev.weight += w;
    else weighted.set(key, { track: t, weight: w });
  };

  favorites.slice(0, 60).forEach((t, i) => add(t, 3.0 - Math.min(1.5, i * 0.03)));
  recent.slice(0, 40).forEach((t, i) => add(t, 2.4 - Math.min(1.4, i * 0.04)));
  for (const pl of playlists.slice(0, 6)) {
    pl.tracks.slice(0, 20).forEach(t => add(t, 1.0));
  }

  const all = Array.from(weighted.values()).sort((a, b) => {
    const jitter = randomize ? (rng() - 0.5) * 2.5 : (rng() - 0.5) * 0.6;
    return b.weight - a.weight + jitter;
  });

  const picked: MusicTrack[] = [];
  const usedArtists = new Set<string>();
  for (const item of all) {
    if (picked.length >= count) break;
    const aKey = normalizePrimaryArtist(item.track);
    if (usedArtists.has(aKey)) continue;
    usedArtists.add(aKey);
    picked.push(item.track);
  }
  if (picked.length < count) {
    for (const item of all) {
      if (picked.length >= count) break;
      if (picked.some(p => p.id === item.track.id)) continue;
      picked.push(item.track);
    }
  }
  return picked;
}

const dailyInFlight = new Map<string, Promise<MusicDailyRecommendResponse>>();
const dailyRevision = new Map<string, number>();

/** 今日推荐（按北京时间自然日持久化锁定；仅在跨日、无记录冷启动升级或手动「换一批」时重新生成） */
export async function getDailyRecommendations(opts?: {
  refresh?: boolean;
  nowMs?: number;
  fetchSimilar?: (
    seedTrack: MusicTrack,
    opts?: { limit?: number; excludeIds?: string[]; excludeKeys?: string[]; bypassCache?: boolean },
  ) => Promise<MusicSimilarResponse>;
}): Promise<MusicDailyRecommendResponse> {
  const nowMs = opts?.nowMs ?? Date.now();
  const dateKey = getBeijingDateKey(nowMs);
  const profile = profileId() ?? 'admin';
  const flightKey = `${profile}:${dateKey}`;
  const isRefresh = Boolean(opts?.refresh);

  const saved = musicStore.getDailyRecommend();
  const favorites = musicStore.getFavorites();
  const recent = musicStore.getRecent();
  const playlists = musicStore.getPlaylists();
  const hasTasteData =
    favorites.length > 0 ||
    recent.length > 0 ||
    playlists.some(pl => pl.tracks.length > 0);

  if (!isRefresh && saved && saved.dateKey === dateKey && saved.tracks.length > 0) {
    const shouldUpgradeColdStart = saved.seedTracks.length === 0 && hasTasteData;
    if (!shouldUpgradeColdStart) {
      return saved;
    }
  }

  if (!isRefresh) {
    const pending = dailyInFlight.get(flightKey);
    if (pending) return pending;
  }

  const nextRev = (dailyRevision.get(flightKey) ?? 0) + (isRefresh ? 1 : 0);
  if (isRefresh) {
    dailyRevision.set(flightKey, nextRev);
  }
  const startRev = dailyRevision.get(flightKey) ?? 0;

  const generate = async (): Promise<MusicDailyRecommendResponse> => {
    const rng = isRefresh ? Math.random : createSeededRandom(`daily:${profile}:${dateKey}`);
    const seeds = pickTasteSeeds(4, isRefresh, rng);
    const prevIds =
      isRefresh && saved && saved.dateKey === dateKey
        ? new Set(saved.tracks.map(t => t.id))
        : null;

    // 冷启动兜底：还没有任何听歌记录时，从热歌榜与精选歌单混合挑选
    if (seeds.length === 0) {
      const [hotRes, discoverRes] = await Promise.allSettled([
        getMusicChartDetail('qq:26'),
        getDiscoverPlaylists('全部精选'),
      ]);
      const pool = new Map<string, ScoredCandidate>();
      const excludeIds = new Set<string>();
      const excludeKeys = new Set<string>();

      if (hotRes.status === 'fulfilled') {
        hotRes.value.tracks.slice(0, 20).forEach((t, idx) => {
          addCandidate(pool, t, 1.2 - idx * 0.02, 'hot_chart', '今日热歌精选', excludeIds, excludeKeys);
        });
      }
      if (discoverRes.status === 'fulfilled' && discoverRes.value.items.length > 0) {
        const samplePl = discoverRes.value.items[0];
        try {
          const detail = await getDiscoverPlaylistDetail(samplePl.id);
          detail.tracks.slice(0, 15).forEach((t, idx) => {
            addCandidate(
              pool,
              t,
              1.15 - idx * 0.02,
              'discover_pl',
              `精选歌单 · ${samplePl.name.slice(0, 12)}`,
              excludeIds,
              excludeKeys,
            );
          });
        } catch {
          // ignore
        }
      }

      const candidates = Array.from(pool.values()).map(c =>
        prevIds?.has(c.track.id) ? { ...c, score: c.score - 0.55 } : c,
      );
      const tracks = rerankDiverse(candidates, 24, {
        maxPerArtist: 2,
        jitter: isRefresh ? 0.35 : 0.18,
        rng,
      });

      if (tracks.length === 0 && saved && saved.dateKey === dateKey && saved.tracks.length > 0) {
        if (isRefresh) throw new Error('暂时无法刷新今日推荐，请稍后重试');
        return saved;
      }

      const res: MusicDailyRecommendResponse = {
        dateKey,
        seedSummary: '暂无收藏或播放记录，为你精选今日口碑热歌；多听几首后会自动贴合你的口味',
        seedTracks: [],
        tracks,
        generatedAt: nowMs,
      };
      if (tracks.length > 0) {
        if (!isRefresh && (dailyRevision.get(flightKey) ?? 0) !== startRev) {
          return musicStore.getDailyRecommend() ?? res;
        }
        return musicStore.setDailyRecommend(res) ?? res;
      }
      return res;
    }

    // 排除刚听过的最近 12 首，保持每日新鲜感
    const excludeIds = new Set<string>(recent.slice(0, 12).map(t => t.id));
    const excludeKeys = new Set<string>(recent.slice(0, 12).map(t => normalizeTrackKey(t.title, t.artist)));

    const similarFn = opts?.fetchSimilar ?? getSimilarTracks;
    const results = await Promise.allSettled(
      seeds.map(seed =>
        similarFn(seed, {
          limit: 12,
          excludeIds: Array.from(excludeIds),
          excludeKeys: Array.from(excludeKeys),
        }),
      ),
    );

    const pool = new Map<string, ScoredCandidate>();
    results.forEach((res, seedIdx) => {
      if (res.status !== 'fulfilled') return;
      const seed = seeds[seedIdx];
      res.value.tracks.forEach((t, idx) => {
        addCandidate(
          pool,
          t,
          1.3 - idx * 0.04,
          `seed_${seedIdx}`,
          t.reason || `因为你常听《${seed.title.slice(0, 12)}》`,
          excludeIds,
          excludeKeys,
          seed.title,
        );
      });
    });

    // 如果结果偏少，用收藏列表里没近期听过的几首老歌补充穿插
    if (pool.size < 16) {
      for (const fav of favorites.slice(0, 30)) {
        if (excludeIds.has(fav.id)) continue;
        addCandidate(pool, fav, 0.65, 'favorite_recall', '重温你的红心收藏', excludeIds, excludeKeys);
      }
    }

    const candidates = Array.from(pool.values()).map(c =>
      prevIds?.has(c.track.id) ? { ...c, score: c.score - 0.55 } : c,
    );
    const tracks = rerankDiverse(candidates, 24, {
      maxPerArtist: 2,
      jitter: isRefresh ? 0.35 : 0.18,
      rng,
    });

    if (tracks.length === 0 && saved && saved.dateKey === dateKey && saved.tracks.length > 0) {
      if (isRefresh) throw new Error('暂时无法刷新今日推荐，请稍后重试');
      return saved;
    }

    const artistNames = Array.from(
      new Set(seeds.map(s => s.artists?.[0]?.name || s.artist.split(/[/、,&]/)[0]).filter(Boolean)),
    ).slice(0, 3);

    const response: MusicDailyRecommendResponse = {
      dateKey,
      seedSummary: `基于你收藏与常听的 ${artistNames.join('、')} 等 ${seeds.length} 组口味多路召回`,
      seedTracks: seeds.map(s => ({ id: s.id, title: s.title, artist: s.artist })),
      tracks,
      generatedAt: nowMs,
    };

    if (tracks.length > 0) {
      if (!isRefresh && (dailyRevision.get(flightKey) ?? 0) !== startRev) {
        return musicStore.getDailyRecommend() ?? response;
      }
      return musicStore.setDailyRecommend(response) ?? response;
    }

    return response;
  };

  if (!isRefresh) {
    const promise = generate().finally(() => {
      if (dailyInFlight.get(flightKey) === promise) {
        dailyInFlight.delete(flightKey);
      }
    });
    dailyInFlight.set(flightKey, promise);
    return promise;
  }

  return generate();
}

/** 私人漫游批次拉取（支持按个人口味无限续播，或按单曲种子漫游） */
export async function getRoamBatch(input: {
  mode?: 'taste' | 'track';
  seedTrack?: MusicTrack;
  excludeIds?: string[];
  excludeKeys?: string[];
  limit?: number;
}): Promise<MusicRoamBatchResponse> {
  const limit = Math.max(6, Math.min(input.limit ?? 12, 24));
  const mode: 'taste' | 'track' = input.mode === 'track' && input.seedTrack ? 'track' : 'taste';
  const excludeIds = new Set<string>(input.excludeIds ?? []);
  const excludeKeys = new Set<string>(input.excludeKeys ?? []);

  if (mode === 'track' && input.seedTrack) {
    const sim = await getSimilarTracks(input.seedTrack, {
      limit,
      excludeIds: Array.from(excludeIds),
      excludeKeys: Array.from(excludeKeys),
    });
    return {
      mode: 'track',
      seedLabel: `单曲漫游 · ${input.seedTrack.title}`,
      tracks: sim.tracks,
    };
  }

  const seeds = pickTasteSeeds(3, true);
  if (input.seedTrack) {
    // 融入当前正在播的曲目作为第一种子，保证衔接顺滑
    if (!seeds.some(s => s.id === input.seedTrack!.id)) {
      seeds.unshift(input.seedTrack);
      if (seeds.length > 3) seeds.pop();
    }
  }

  if (seeds.length === 0) {
    const daily = await getDailyRecommendations({ refresh: true });
    const filtered = daily.tracks.filter(
      t => !excludeIds.has(t.id) && !excludeKeys.has(normalizeTrackKey(t.title, t.artist)),
    );
    return {
      mode: 'taste',
      seedLabel: '私人漫游 · 精选发现',
      tracks: filtered.slice(0, limit),
    };
  }

  const results = await Promise.allSettled(
    seeds.map(seed =>
      getSimilarTracks(seed, {
        limit: 10,
        excludeIds: Array.from(excludeIds),
        excludeKeys: Array.from(excludeKeys),
      }),
    ),
  );

  const pool = new Map<string, ScoredCandidate>();
  results.forEach((res, idx) => {
    if (res.status !== 'fulfilled') return;
    const seed = seeds[idx];
    res.value.tracks.forEach((t, rIdx) => {
      addCandidate(
        pool,
        t,
        1.25 - rIdx * 0.04,
        `roam_${idx}`,
        t.reason || `漫游自《${seed.title.slice(0, 12)}》`,
        excludeIds,
        excludeKeys,
        seed.title,
      );
    });
  });

  const tracks = rerankDiverse(Array.from(pool.values()), limit, {
    maxPerArtist: 2,
    jitter: 0.3,
  });

  const artistLabel = Array.from(
    new Set(seeds.map(s => s.artists?.[0]?.name || s.artist.split(/[/、,&]/)[0]).filter(Boolean)),
  )
    .slice(0, 2)
    .join(' / ');

  return {
    mode: 'taste',
    seedLabel: artistLabel ? `私人漫游 · ${artistLabel} 等口味` : '私人漫游',
    tracks,
  };
}

/** 精选歌单发现页 */
export async function getDiscoverPlaylists(
  categoryRaw = '全部精选',
): Promise<MusicDiscoverPlaylistsResponse> {
  const category = DISCOVER_PLAYLIST_CATEGORIES.includes(categoryRaw) ? categoryRaw : '全部精选';
  const cacheKey = `discover-playlists:${category}`;
  const cached = getCached<MusicDiscoverPlaylistsResponse>(cacheKey);
  if (cached) return cached;

  const items: MusicDiscoverPlaylistSummary[] = [];

  if (category === '全部精选') {
    const [wyPersRes, qqFeedRes] = await Promise.allSettled([
      fetchJson('https://music.163.com/api/personalized/playlist?limit=18', {
        headers: NETEASE_HEADERS,
        timeoutMs: 8000,
      }) as Promise<Record<string, unknown>>,
      qqMusicuPost('music.playlist.PlaylistSquare', 'GetRecommendFeed', { From: 0, Size: 14 }),
    ]);

    const wyList: MusicDiscoverPlaylistSummary[] = [];
    if (wyPersRes.status === 'fulfilled' && Array.isArray(wyPersRes.value.result)) {
      for (const row of wyPersRes.value.result) {
        const r = (row || {}) as Record<string, unknown>;
        const id = String(r.id || '').trim();
        const name = String(r.name || '').trim();
        if (!id || !name) continue;
        wyList.push({
          id: `wy:${id}`,
          platform: 'wy',
          rawId: id,
          name,
          cover: normalizeImageUrl(String(r.picUrl || ''), '500y500'),
          creator: '网易云精选',
          description: String(r.copywriter || ''),
          playCount: Number(r.playCount) || undefined,
          trackCount: Number(r.trackCount) || undefined,
          tags: ['精选'],
          copywriter: String(r.copywriter || '') || undefined,
        });
      }
    }

    const qqList: MusicDiscoverPlaylistSummary[] = [];
    if (qqFeedRes.status === 'fulfilled' && Array.isArray(qqFeedRes.value.List)) {
      for (const row of qqFeedRes.value.List) {
        const pl = ((row as Record<string, unknown>)?.Playlist || {}) as Record<string, unknown>;
        const basic = (pl.basic || {}) as Record<string, unknown>;
        const tid = String(basic.tid || '').trim();
        const title = decodeHtmlEntities(String(basic.title || '').trim());
        if (!tid || !title) continue;
        const coverObj = (basic.cover || {}) as Record<string, unknown>;
        const creatorObj = (basic.creator || {}) as Record<string, unknown>;
        const rawCover = String(coverObj.medium_url || coverObj.default_url || coverObj.small_url || '');
        const desc = decodeHtmlEntities(String(basic.desc || '').replace(/<[^>]+>/g, ' ').trim());
        qqList.push({
          id: `tx:${tid}`,
          platform: 'tx',
          rawId: tid,
          name: title,
          cover: normalizeImageUrl(rawCover),
          creator: decodeHtmlEntities(String(creatorObj.nick || 'QQ 音乐达人')),
          description: desc,
          playCount: Number(basic.play_cnt) || undefined,
          trackCount: Number(basic.song_cnt) || undefined,
          tags: ['QQ精选'],
        });
      }
    }

    // 交错合并网易云与 QQ 精选歌单
    const maxLen = Math.max(wyList.length, qqList.length);
    for (let i = 0; i < maxLen; i++) {
      if (wyList[i]) items.push(wyList[i]);
      if (qqList[i]) items.push(qqList[i]);
    }
  } else {
    const json = (await fetchJson(
      `https://music.163.com/api/playlist/highquality/list?cat=${encodeURIComponent(category)}&limit=24`,
      { headers: NETEASE_HEADERS, timeoutMs: 8000 },
    )) as Record<string, unknown>;
    const playlists = Array.isArray(json.playlists) ? json.playlists : [];
    for (const row of playlists) {
      const r = (row || {}) as Record<string, unknown>;
      const id = String(r.id || '').trim();
      const name = String(r.name || '').trim();
      if (!id || !name) continue;
      const creator = (r.creator || {}) as Record<string, unknown>;
      const tags = Array.isArray(r.tags)
        ? r.tags.map(t => String(t)).filter(Boolean)
        : r.tag
          ? String(r.tag).split(',').filter(Boolean)
          : [category];
      items.push({
        id: `wy:${id}`,
        platform: 'wy',
        rawId: id,
        name,
        cover: normalizeImageUrl(String(r.coverImgUrl || ''), '500y500'),
        creator: String(creator.nickname || '网易云精品'),
        description: String(r.description || r.copywriter || ''),
        playCount: Number(r.playCount) || undefined,
        trackCount: Number(r.trackCount) || undefined,
        tags: tags.slice(0, 3),
        copywriter: String(r.copywriter || '') || undefined,
      });
    }
  }

  const response: MusicDiscoverPlaylistsResponse = {
    category,
    categories: DISCOVER_PLAYLIST_CATEGORIES,
    items,
  };
  return setCached(cacheKey, response, 15 * 60_000);
}

/** 精选歌单详情（复用已有外部歌单全量解析器） */
export async function getDiscoverPlaylistDetail(id: string): Promise<MusicDiscoverPlaylistDetail> {
  const cacheKey = `discover-playlist-detail:${id}`;
  const cached = getCached<MusicDiscoverPlaylistDetail>(cacheKey);
  if (cached) return cached;

  const [prefix, rawId] = id.split(':');
  if (!rawId || (prefix !== 'wy' && prefix !== 'tx')) {
    throw new Error('无效的精选歌单 ID');
  }

  const url =
    prefix === 'tx'
      ? `https://y.qq.com/n/ryqq/playlist/${rawId}`
      : `https://music.163.com/#/playlist?id=${rawId}`;

  const parsed = await parseExternalPlaylist({ mode: 'link', content: url });
  const detail: MusicDiscoverPlaylistDetail = {
    id,
    platform: prefix,
    rawId,
    name: parsed.name,
    cover: parsed.cover,
    creator: parsed.creator || parsed.origin,
    description: parsed.description,
    trackCount: parsed.tracks.length,
    tags:
      parsed.tags && parsed.tags.length > 0
        ? [prefix === 'tx' ? 'QQ 音乐' : '网易云音乐', ...parsed.tags]
        : [prefix === 'tx' ? 'QQ 音乐' : '网易云音乐'],
    tracks: parsed.tracks,
  };
  return setCached(cacheKey, detail, 20 * 60_000);
}

/** AI 心情电台状态查询（直接复用全局 AI 设置） */
export function getAiRadioStatus(): MusicAiRadioStatus {
  const s = store.getAiMatchSettings();
  const configured = Boolean(s.baseURL && s.apiKey && s.model);
  const hasTasteData =
    musicStore.getFavorites().length > 0 || musicStore.getRecent().length > 0;
  return {
    configured,
    enabled: Boolean(s.enabled),
    model: s.model || '',
    baseURL: s.baseURL || '',
    hasTasteData,
    presets: AI_RADIO_PRESETS,
  };
}

interface AiPickedSong {
  title: string;
  artist: string;
  reason?: string;
}

interface AiCuratedPayload {
  title?: string;
  subtitle?: string;
  moodTags?: string[];
  tracks?: AiPickedSong[];
}

function extractJsonObject(raw: string): AiCuratedPayload | null {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1)) as AiCuratedPayload;
  } catch {
    return null;
  }
}

/** 并发把歌名+歌手映射为可播放曲目（自动匹配最准确版本） */
async function resolveCuratedSongs(
  items: AiPickedSong[],
  excludeKeys: Set<string>,
): Promise<MusicRecommendTrack[]> {
  const results: MusicRecommendTrack[] = [];
  const seenKeys = new Set<string>(excludeKeys);
  const CONCURRENCY = 5;

  for (let i = 0; i < items.length; i += CONCURRENCY) {
    const batch = items.slice(i, i + CONCURRENCY);
    const settled = await Promise.allSettled(
      batch.map(async item => {
        const title = String(item.title || '').trim();
        const artist = String(item.artist || '').trim();
        if (!title) return null;
        const query = artist ? `${title} ${artist}` : title;
        const hits = (await searchMusicTracks(query, 'all', 1)).slice(0, 6);
        if (hits.length === 0) return null;

        const targetTitleNorm = title.toLowerCase().replace(/[\s\p{P}]/gu, '');
        const targetArtistNorm = artist.toLowerCase().replace(/[\s\p{P}]/gu, '');

        let best = hits[0];
        let bestScore = -1;
        for (const h of hits) {
          if (isJunkCandidate(h.title, title)) continue;
          const hTitle = h.title.toLowerCase().replace(/[\s\p{P}]/gu, '');
          const hArtist = h.artist.toLowerCase().replace(/[\s\p{P}]/gu, '');
          let score = 0;
          if (hTitle === targetTitleNorm) score += 5;
          else if (hTitle.includes(targetTitleNorm) || targetTitleNorm.includes(hTitle)) score += 3;
          if (targetArtistNorm && (hArtist.includes(targetArtistNorm) || targetArtistNorm.includes(hArtist))) {
            score += 4;
          }
          if (h.cover) score += 0.5;
          if (h.platform === 'tx') score += 0.3;
          if (score > bestScore) {
            bestScore = score;
            best = h;
          }
        }
        if (bestScore < 2) return null;
        return {
          ...best,
          reason: String(item.reason || '').trim() || undefined,
          channels: ['ai_radio'],
        } as MusicRecommendTrack;
      }),
    );

    for (const r of settled) {
      if (r.status !== 'fulfilled' || !r.value) continue;
      const key = normalizeTrackKey(r.value.title, r.value.artist);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      results.push(r.value);
    }
  }

  return results;
}

/** 本地智能兜底：未配置 LLM 时按关键词映射精选分类歌单 + 多路推荐 */
async function generateLocalMoodFallback(
  prompt: string,
  useTaste: boolean,
  notice?: string,
): Promise<MusicAiRadioResponse> {
  const keywordCatMap: Array<[RegExp, string, string[]]> = [
    [/(深夜|晚安|失眠|熬夜|夜|独处|写代码|安静)/i, '夜晚', ['深夜', '氛围', '独处']],
    [/(学习|工作|专注|阅读|纯音乐|配乐|钢琴|吉他|器乐)/i, '轻音乐', ['专注', '器乐', '轻音乐']],
    [/(雨|散步|民谣|治愈|温柔|平静|咖啡)/i, '民谣', ['温柔', '民谣', '松弛']],
    [/(粤语|港风|香港|怀旧|老歌|经典|90|80)/i, '粤语', ['港风', '怀旧', '经典']],
    [/(摇滚|燃|热血|提神|运动|跑步|健身|鼓点)/i, '摇滚', ['摇滚', '高能', '提神']],
    [/(日系|日语|动漫|二次元|ACG|日剧)/i, '日语', ['日系', '治愈', 'ACG']],
    [/(韩语|韩剧|K-Pop|韩流)/i, '韩语', ['韩语', '流行']],
    [/(兜风|开车|City\s*Pop|R&B|律动|复古|爵士)/i, 'R&B/Soul', ['律动', '复古', 'R&B']],
    [/(电子|电音|Lo-Fi|合成器|赛博)/i, '电子', ['电子', '氛围']],
    [/(欧美|英文|英语|西方)/i, '欧美', ['欧美', '质感']],
    [/(古风|国风|戏腔|武侠)/i, '古风', ['古风', '意境']],
    [/(独立|小众|另类|后摇)/i, '另类/独立', ['独立', '小众']],
  ];

  let matchedCat = '华语';
  let moodTags = ['精选', '心情电台'];
  for (const [re, cat, tags] of keywordCatMap) {
    if (re.test(prompt)) {
      matchedCat = cat;
      moodTags = tags;
      break;
    }
  }

  const playlistsRes = await getDiscoverPlaylists(matchedCat);
  const pickedPls = playlistsRes.items.slice(0, 2);
  const pool = new Map<string, ScoredCandidate>();
  const excludeIds = new Set<string>();
  const excludeKeys = new Set<string>();

  const plDetails = await Promise.allSettled(
    pickedPls.map(p => getDiscoverPlaylistDetail(p.id)),
  );
  plDetails.forEach((res, idx) => {
    if (res.status !== 'fulfilled') return;
    const plName = pickedPls[idx]?.name || matchedCat;
    res.value.tracks.slice(0, 20).forEach((t, tIdx) => {
      addCandidate(
        pool,
        t,
        1.2 - tIdx * 0.02,
        'mood_playlist',
        `契合「${matchedCat}」氛围 · 来自《${plName.slice(0, 12)}》`,
        excludeIds,
        excludeKeys,
      );
    });
  });

  if (useTaste) {
    const roam = await getRoamBatch({ mode: 'taste', limit: 8 }).catch(() => null);
    roam?.tracks.forEach((t, idx) => {
      addCandidate(
        pool,
        t,
        1.15 - idx * 0.03,
        'taste_blend',
        t.reason || '融合你的日常口味',
        excludeIds,
        excludeKeys,
      );
    });
  }

  const tracks = rerankDiverse(Array.from(pool.values()), 18, { maxPerArtist: 2, jitter: 0.4 });
  return {
    id: `local-${crypto.randomBytes(4).toString('hex')}`,
    prompt,
    title: `${matchedCat} · 氛围电台`,
    subtitle: `已按「${prompt.slice(0, 32)}」匹配 ${matchedCat} 精选歌单${useTaste ? '并融入你的口味' : ''}`,
    moodTags,
    usedAi: false,
    notice: notice || '当前未配置大模型 API，已使用本地歌单智能匹配；配置 OpenAI 兼容模型后可解锁 AI 深度策展与单曲推荐理由',
    tracks,
    generatedAt: Date.now(),
  };
}

/** AI 心情电台生成 */
export async function generateAiMoodRadio(input: {
  prompt: string;
  useTaste?: boolean;
  count?: number;
}): Promise<MusicAiRadioResponse> {
  const prompt = String(input.prompt || '').trim();
  if (!prompt) {
    throw new Error('请输入你想听的心情、场景或风格描述');
  }
  const useTaste = input.useTaste !== false;
  const count = Math.max(8, Math.min(input.count ?? 16, 22));
  const aiSettings = store.getAiMatchSettings();

  if (!aiSettings.baseURL || !aiSettings.apiKey || !aiSettings.model) {
    return generateLocalMoodFallback(prompt, useTaste);
  }

  let url = aiSettings.baseURL.replace(/\/+$/, '');
  if (!url.endsWith('/chat/completions')) {
    url += '/chat/completions';
  }

  const favorites = musicStore.getFavorites();
  const recent = musicStore.getRecent();
  const tasteList = [...favorites.slice(0, 15), ...recent.slice(0, 15)];
  const uniqueTasteMap = new Map<string, MusicTrack>();
  for (const t of tasteList) {
    uniqueTasteMap.set(normalizeTrackKey(t.title, t.artist), t);
  }
  const tasteSample = Array.from(uniqueTasteMap.values()).slice(0, 22);
  const tasteBlock =
    useTaste && tasteSample.length > 0
      ? `\n用户平时收藏与常听参考（请参考风格但尽量不要直接重复这些歌）：\n${tasteSample
          .map(t => `- ${t.title} - ${t.artist}`)
          .join('\n')}`
      : '';

  const systemPrompt = [
    '你是一位资深音乐策展人和电台 DJ，精通华语、粤语、欧美、日语、韩语以及各类独立/电子/摇滚/纯音乐曲库。',
    '根据用户的场景、情绪或口味要求，策划一份真实存在、各大中文音乐平台（QQ音乐/网易云音乐）可搜到的高质量歌单。',
    '严格要求：',
    `1. 推荐 ${count + 4} 首真实歌曲，确保歌名和歌手名准确，禁止编造不存在的歌；`,
    '2. 同一歌手最多出现 1~2 首，注重层次感、流畅度和发现感；',
    '3. 为每首歌写一句简短有温度的中文推荐理由（12~26字），说清楚为什么贴合当前氛围；',
    '4. 只输出严格合法的 JSON，不要输出任何额外说明文字：',
    '{"title":"4-12字电台标题","subtitle":"15-35字氛围导语","moodTags":["标签1","标签2","标签3"],"tracks":[{"title":"歌名","artist":"歌手名","reason":"推荐理由"}]}',
  ].join('\n');

  const userPrompt = `用户需求：${prompt}${tasteBlock}`;

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aiSettings.apiKey}`,
      },
      body: JSON.stringify({
        model: aiSettings.model,
        temperature: 0.85,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
      signal: AbortSignal.timeout(40_000),
    });

    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 160);
      throw new Error(`AI 接口返回 HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
    }

    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = json.choices?.[0]?.message?.content || '';
    const parsed = extractJsonObject(content);
    if (!parsed || !Array.isArray(parsed.tracks) || parsed.tracks.length === 0) {
      throw new Error('AI 返回格式无法解析为歌单列表');
    }

    const excludeKeys = new Set<string>();
    const resolved = await resolveCuratedSongs(parsed.tracks.slice(0, count + 6), excludeKeys);
    if (resolved.length === 0) {
      throw new Error('AI 推荐的曲目暂未在曲库匹配到可播版本');
    }

    return {
      id: `ai-${crypto.randomBytes(4).toString('hex')}`,
      prompt,
      title: String(parsed.title || 'AI 定制心情电台').slice(0, 28),
      subtitle: String(parsed.subtitle || prompt).slice(0, 80),
      moodTags: Array.isArray(parsed.moodTags)
        ? parsed.moodTags.map(t => String(t).trim()).filter(Boolean).slice(0, 4)
        : ['AI 策展'],
      usedAi: true,
      model: aiSettings.model,
      tracks: resolved.slice(0, count),
      generatedAt: Date.now(),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return generateLocalMoodFallback(prompt, useTaste, `AI 策展暂时不可用（${msg}），已自动切换本地歌单兜底`);
  }
}
