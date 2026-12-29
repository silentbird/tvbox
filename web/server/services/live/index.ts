import { parseWikisportHlsUrl, WIKISPORT_HLS_SOURCE } from '../../shared/wikisport.js';
import { proxyService } from '../proxy.js';
import { store } from '../store.js';
import {
  getBilibiliRecommend,
  getBilibiliRoomStatus,
  normalizeBilibiliRoomId,
  resolveBilibiliRoom,
  searchBilibiliRooms,
} from './bilibili.js';
import {
  getDouyinRecommend,
  getDouyinRoomStatus,
  resolveDouyinInput,
  resolveDouyinRoom,
  searchDouyinRooms,
} from './douyin.js';
import {
  getDouyuRecommend,
  getDouyuRoomStatus,
  normalizeDouyuRoomId,
  resolveDouyuRoom,
  searchDouyuRooms,
} from './douyu.js';
import {
  getHuyaRecommend,
  getHuyaRoomStatus,
  normalizeHuyaRoomId,
  resolveHuyaRoom,
  searchHuyaRooms,
} from './huya.js';
import { iptvService } from './iptv.js';
import type {
  LiveCategoryItem,
  LiveFavoriteItem,
  LivePlatform,
  LiveResolvedRoom,
  LiveRoomCard,
  LiveRoomStatus,
  WebLivePlatform,
} from './types.js';

export const LIVE_CATEGORIES: LiveCategoryItem[] = [
  { id: 'all', label: '热门' },
  {
    id: 'lol',
    label: '英雄联盟',
    bilibili: { parentAreaId: 2, areaId: 86 },
    huya: { gameId: 1 },
    douyu: { cate2: '1' },
    douyin: { key: '1_1010014', label: '英雄联盟' },
  },
  {
    id: 'wzry',
    label: '王者荣耀',
    bilibili: { parentAreaId: 3, areaId: 35 },
    huya: { gameId: 2336 },
    douyu: { cate2: '181' },
    douyin: { key: '1_1010045', label: '王者荣耀' },
  },
  {
    id: 'dota2',
    label: 'DOTA2',
    bilibili: { parentAreaId: 2, areaId: 92 },
    huya: { gameId: 7 },
    douyu: { cate2: '3' },
  },
  {
    id: 'valorant',
    label: '无畏契约',
    bilibili: { parentAreaId: 2, areaId: 329 },
    huya: { gameId: 5937 },
    douyu: { cate2: '1501' },
    douyin: { key: '1_1010017', label: '无畏契约' },
  },
  {
    id: 'cs2',
    label: 'CS2',
    bilibili: { parentAreaId: 2, areaId: 89 },
    huya: { gameId: 862 },
    douyu: { cate2: '6' },
    douyin: { key: '1_1010003', label: 'CSGO' },
  },
  {
    id: 'host',
    label: '主机单机',
    bilibili: { parentAreaId: 6, areaId: 0 },
    huya: { gameId: 100002 },
    douyu: { cate2: '19' },
  },
  {
    id: 'ent',
    label: '聊天娱乐',
    bilibili: { parentAreaId: 1, areaId: 0 },
    huya: { gameId: 1663 },
    douyu: { cate2: '201' },
    douyin: { key: '4_101', label: '聊天' },
  },
];

interface CachedStatus {
  status: LiveRoomStatus;
  at: number;
}

const statusCache = new Map<string, CachedStatus>();
const STATUS_TTL_MS = 25_000;

type RecommendResult = { items: LiveRoomCard[]; errors: Record<string, string>; hasMore: boolean };
const recommendCache = new Map<
  string,
  { data: RecommendResult; freshUntil: number; staleUntil: number }
>();
const recommendInFlight = new Map<string, Promise<RecommendResult>>();
const RECOMMEND_FRESH_MS = 30_000;
const RECOMMEND_STALE_MS = 3 * 60_000;

const resolveCache = new Map<string, { data: LiveResolvedRoom; expiresAt: number }>();
const resolveInFlight = new Map<string, Promise<LiveResolvedRoom>>();
const RESOLVE_TTL_MS = 10_000;

function parseLiveUrl(input: string): URL {
  if (!WIKISPORT_HLS_SOURCE.exec(input)?.[1]) return new URL(input);
  const media = parseWikisportHlsUrl(input);
  if (!media) throw new Error('无效的 Wikisport 直播地址');
  return new URL(media);
}

export async function parseLiveInput(raw: string): Promise<{ platform: LivePlatform; roomId: string }> {
  const text = raw.trim();
  if (!text) {
    throw new Error('请输入房间号或直播间链接');
  }
  if (/^\d+$/.test(text)) {
    return { platform: 'bilibili', roomId: text };
  }
  if (/^iptv:/i.test(text)) {
    const channelId = text.slice(5).trim();
    if (!channelId) throw new Error('请提供有效的 IPTV 频道标识');
    return { platform: 'iptv', roomId: channelId };
  }
  // 支持直接粘贴抖音/各平台 App 复制的整段分享文案（自动提取其中的 http/https 链接）
  const embeddedUrl = text.match(/(?:https?:\/\/|^\/p\/ah\.html\?url=)[^\s"'<>]+/i)?.[0] || text;
  let url: URL;
  try {
    url = parseLiveUrl(embeddedUrl);
  } catch {
    throw new Error('请输入有效的直播链接或 B 站房间号');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('仅支持 http / https 直播链接');
  }
  const host = url.hostname.toLowerCase();
  const isDomain = (d: string) => host === d || host.endsWith('.' + d);

  if (/\.(m3u8|flv)$/i.test(url.pathname)) {
    return { platform: 'direct', roomId: url.href };
  }
  if (isDomain('bilibili.com')) {
    return { platform: 'bilibili', roomId: normalizeBilibiliRoomId(url.href) };
  }
  if (isDomain('huya.com')) {
    return { platform: 'huya', roomId: normalizeHuyaRoomId(url.href) };
  }
  if (isDomain('douyu.com')) {
    return { platform: 'douyu', roomId: normalizeDouyuRoomId(url.href) };
  }
  if (isDomain('douyin.com') || isDomain('amemv.com') || isDomain('iesdouyin.com')) {
    return { platform: 'douyin', roomId: await resolveDouyinInput(url.href) };
  }
  throw new Error('支持哔哩哔哩、虎牙、斗鱼、抖音、Wikisport 播放器链接或 .flv/.m3u8 直链');
}

function getBiliCookie(): string {
  return store.getLiveSettings().bilibiliCookie;
}

function getDouyinCookie(): string {
  return store.getLiveSettings().douyinCookie;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise.finally(() => {
      if (timer) clearTimeout(timer);
    }),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label}请求超时`)), ms);
    }),
  ]);
}

export async function getLiveRecommend(
  platform: WebLivePlatform | 'all' = 'all',
  categoryId = 'all',
  page = 1,
): Promise<RecommendResult> {
  const safePage = Math.max(1, page);
  const cacheKey = `${platform}:${categoryId}:${safePage}`;
  const now = Date.now();
  const cached = recommendCache.get(cacheKey);
  if (cached && cached.freshUntil > now) {
    return cached.data;
  }

  const runFetch = (): Promise<RecommendResult> => {
    const existing = recommendInFlight.get(cacheKey);
    if (existing) return existing;
    const task = fetchLiveRecommendUncached(platform, categoryId, safePage)
      .then(data => {
        if (data.items.length > 0) {
          const ts = Date.now();
          if (recommendCache.size >= 80) {
            const oldestKey = recommendCache.keys().next().value;
            if (oldestKey) recommendCache.delete(oldestKey);
          }
          recommendCache.set(cacheKey, {
            data,
            freshUntil: ts + RECOMMEND_FRESH_MS,
            staleUntil: ts + RECOMMEND_STALE_MS,
          });
        }
        return data;
      })
      .finally(() => {
        if (recommendInFlight.get(cacheKey) === task) {
          recommendInFlight.delete(cacheKey);
        }
      });
    recommendInFlight.set(cacheKey, task);
    return task;
  };

  if (cached && cached.staleUntil > now) {
    void runFetch().catch(() => {});
    return cached.data;
  }

  return runFetch();
}

async function fetchLiveRecommendUncached(
  platform: WebLivePlatform | 'all',
  categoryId: string,
  safePage: number,
): Promise<RecommendResult> {
  const cat = LIVE_CATEGORIES.find(c => c.id === categoryId) || LIVE_CATEGORIES[0];
  const targets: WebLivePlatform[] =
    platform === 'all' ? ['bilibili', 'huya', 'douyu', 'douyin'] : [platform];
  // 控制单页卡片数量避免 DOM 与图片代理过载：全部平台每平台 10 个（共 40 个），单平台 24 个
  const perPlatform = targets.length > 1 ? 10 : 24;

  const errors: Record<string, string> = {};
  let hasMore = false;

  const results = await Promise.all(
    targets.map(async p => {
      try {
        if (p === 'bilibili') {
          const biliUpPage = targets.length > 1 ? Math.floor((safePage - 1) / 2) + 1 : safePage;
          const biliOffset = targets.length > 1 ? ((safePage - 1) % 2) * perPlatform : 0;
          const raw = await withTimeout(
            getBilibiliRecommend(cat.bilibili, biliUpPage, getBiliCookie()),
            7_000,
            p,
          );
          const sliced = raw.slice(biliOffset, biliOffset + perPlatform);
          if (raw.length >= biliOffset + perPlatform) hasMore = true;
          return sliced;
        }
        if (p === 'douyin') {
          // 抖音未映射到该细分类目时：聚合模式返回空，单选抖音时兜底热门游戏分区
          const partition =
            cat.id === 'all'
              ? undefined
              : cat.douyin ?? (targets.length === 1 ? { key: '4_103', label: '游戏' } : null);
          if (partition === null) return [] as LiveRoomCard[];
          const raw = await withTimeout(
            getDouyinRecommend(partition, safePage, getDouyinCookie()),
            8_000,
            p,
          );
          const sliced = raw.slice(0, perPlatform);
          if (!partition && safePage < 2 && raw.length > 0) hasMore = true;
          return sliced;
        }
        // 虎牙/斗鱼单页上游通常返回 ~120 条，按 perPlatform 虚拟分页避免一次吐出 120 张卡片
        const upstreamBlock = 120;
        const startGlobal = (safePage - 1) * perPlatform;
        const upPage = Math.floor(startGlobal / upstreamBlock) + 1;
        const offset = startGlobal % upstreamBlock;
        const task =
          p === 'huya'
            ? getHuyaRecommend(cat.huya?.gameId ?? 0, upPage)
            : getDouyuRecommend(cat.douyu?.cate2 ?? '', upPage);
        const raw = await withTimeout(task, 7_000, p);
        const sliced = raw.slice(offset, offset + perPlatform);
        if (raw.length > offset + perPlatform || raw.length >= 60) hasMore = true;
        return sliced;
      } catch (err) {
        errors[p] = err instanceof Error ? err.message : String(err);
        return [] as LiveRoomCard[];
      }
    }),
  );

  // 多平台聚合时交错合并，保证首屏三平台均衡展示
  let merged: LiveRoomCard[] = [];
  if (targets.length === 1) {
    merged = results[0];
  } else {
    const maxLen = Math.max(...results.map(r => r.length), 0);
    for (let i = 0; i < maxLen; i++) {
      for (const arr of results) {
        if (arr[i]) merged.push(arr[i]);
      }
    }
  }

  return { items: merged, errors, hasMore };
}

export async function searchLiveRooms(
  keyword: string,
  platform: WebLivePlatform | 'all' = 'all',
  page = 1,
): Promise<{ items: LiveRoomCard[]; errors: Record<string, string> }> {
  const kw = keyword.trim();
  if (!kw) return { items: [], errors: {} };
  const targets: WebLivePlatform[] =
    platform === 'all' ? ['bilibili', 'huya', 'douyu', 'douyin'] : [platform];

  const errors: Record<string, string> = {};
  const results = await Promise.all(
    targets.map(async p => {
      try {
        if (p === 'bilibili') return await searchBilibiliRooms(kw, page, getBiliCookie());
        if (p === 'huya') return await searchHuyaRooms(kw, page);
        if (p === 'douyin') {
          const res = await searchDouyinRooms(kw, page, getDouyinCookie());
          if (res.notice) {
            errors.douyin = res.notice;
          }
          return res.items;
        }
        return await searchDouyuRooms(kw, page);
      } catch (err) {
        errors[p] = err instanceof Error ? err.message : String(err);
        return [] as LiveRoomCard[];
      }
    }),
  );

  // 开播中的排前面，再按平台交错
  const liveItems: LiveRoomCard[] = [];
  const offlineItems: LiveRoomCard[] = [];
  const maxLen = Math.max(...results.map(r => r.length), 0);
  for (let i = 0; i < maxLen; i++) {
    for (const arr of results) {
      const item = arr[i];
      if (!item) continue;
      if (item.isLive) liveItems.push(item);
      else offlineItems.push(item);
    }
  }

  return { items: [...liveItems, ...offlineItems], errors };
}

export async function resolveLiveRoom(
  platform: LivePlatform,
  roomId: string,
  quality?: number,
  line?: string,
  bypassCache = false,
): Promise<LiveResolvedRoom> {
  const cacheKey = `${platform}:${roomId}:${quality ?? ''}:${line ?? ''}`;
  if (!bypassCache) {
    const hit = resolveCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      return hit.data;
    }
    const existing = resolveInFlight.get(cacheKey);
    if (existing) return existing;
  }

  const task = (async (): Promise<LiveResolvedRoom> => {
    let resolved: LiveResolvedRoom;
    if (platform === 'bilibili') {
      resolved = await resolveBilibiliRoom(roomId, quality ?? 10000, getBiliCookie());
    } else if (platform === 'huya') {
      resolved = await resolveHuyaRoom(roomId, quality ?? 0);
    } else if (platform === 'douyu') {
      resolved = await resolveDouyuRoom(roomId, quality ?? 0, line ?? '');
    } else if (platform === 'douyin') {
      resolved = await resolveDouyinRoom(roomId, quality ?? 0, getDouyinCookie());
    } else if (platform === 'direct') {
      const parsed = parseLiveUrl(roomId);
      const kind: 'flv' | 'hls' = /\.m3u8$/i.test(parsed.pathname) ? 'hls' : 'flv';
      resolved = {
        platform: 'direct',
        roomId: parsed.href,
        inputId: parsed.href,
        title: `直播直链 · ${parsed.hostname}`,
        anchorName: parsed.hostname,
        anchorId: '',
        avatar: '',
        cover: '',
        isLive: true,
        online: 0,
        qualities: [{ value: 0, label: '源画质' }],
        requestedQuality: 0,
        lines: [{ value: '0', label: '直链' }],
        line: '0',
        sources: [{ url: parsed.href, type: kind, quality: 0, line: '直链' }],
      };
    } else if (platform === 'iptv') {
      resolved = await iptvService.resolveIptvRoom(roomId, line);
    } else {
      throw new Error('不支持的直播平台');
    }

    // 纯前端直连模式：不再创建服务端直播反代会话，直接返回源 CDN 地址与必需请求头（0 VPS 流量）
    const directSources = resolved.sources.map(src => ({
      ...src,
      proxyUrl: undefined,
    }));

    const out: LiveResolvedRoom = {
      ...resolved,
      sources: directSources,
    };

    if (out.isLive && out.sources.length > 0) {
      if (resolveCache.size >= 120) {
        const oldestKey = resolveCache.keys().next().value;
        if (oldestKey) resolveCache.delete(oldestKey);
      }
      resolveCache.set(cacheKey, { data: out, expiresAt: Date.now() + RESOLVE_TTL_MS });
    }
    return out;
  })().finally(() => {
    if (resolveInFlight.get(cacheKey) === task) {
      resolveInFlight.delete(cacheKey);
    }
  });

  if (!bypassCache) {
    resolveInFlight.set(cacheKey, task);
  }
  return task;
}

export async function getLiveRoomStatus(
  platform: LivePlatform,
  roomId: string,
  bypassCache = false,
): Promise<LiveRoomStatus> {
  const key = `${platform}:${roomId}`;
  const cached = statusCache.get(key);
  if (!bypassCache && cached && Date.now() - cached.at < STATUS_TTL_MS) {
    return cached.status;
  }

  let status: LiveRoomStatus;
  if (platform === 'bilibili') {
    status = await getBilibiliRoomStatus(roomId, getBiliCookie());
  } else if (platform === 'huya') {
    status = await getHuyaRoomStatus(roomId);
  } else if (platform === 'douyu') {
    status = await getDouyuRoomStatus(roomId);
  } else if (platform === 'douyin') {
    status = await getDouyinRoomStatus(roomId, getDouyinCookie());
  } else if (platform === 'iptv') {
    status = await iptvService.getIptvRoomStatus(roomId);
  } else {
    status = {
      platform,
      roomId,
      isLive: false,
      title: roomId,
      anchorName: roomId,
      avatar: '',
      cover: '',
      online: 0,
    };
  }

  statusCache.set(key, { status, at: Date.now() });
  if (statusCache.size > 200) {
    const firstKey = statusCache.keys().next().value;
    if (firstKey) statusCache.delete(firstKey);
  }
  return status;
}

export async function checkFavoritesStatus(
  favorites: LiveFavoriteItem[],
  bypassCache = false,
): Promise<Record<string, LiveRoomStatus>> {
  const result: Record<string, LiveRoomStatus> = {};
  const queue = favorites.filter(
    f =>
      f.platform === 'bilibili' ||
      f.platform === 'huya' ||
      f.platform === 'douyu' ||
      f.platform === 'douyin' ||
      f.platform === 'iptv',
  );
  let cursor = 0;
  const concurrency = Math.min(5, Math.max(1, queue.length));

  const worker = async () => {
    while (cursor < queue.length) {
      const item = queue[cursor++];
      try {
        result[item.id] = await getLiveRoomStatus(item.platform, item.roomId, bypassCache);
      } catch {
        result[item.id] = {
          platform: item.platform,
          roomId: item.roomId,
          isLive: false,
          title: item.title,
          anchorName: item.anchorName,
          avatar: item.avatar,
          cover: '',
          online: 0,
        };
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return result;
}
