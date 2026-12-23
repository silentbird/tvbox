import type { QueryClient } from '@tanstack/react-query';
import { api } from './api';
import { liveApi } from './liveApi';
import { musicApi } from './musicApi';
import { readSwrCache, wrapSwrQuery, writeSwrCache } from './swrCache';
import type { LivePlatform } from './liveTypes';
import type { TMDBMediaType, VodMetadata } from './types';

/**
 * 全站路由 chunk 与数据「意图预加载 + 空闲预热」中心：
 * 1. 所有懒加载页面的 dynamic import 统一收口在这里，避免重复定义；
 * 2. 首屏稳定后空闲分批预加载高频路由 chunk，消除首次跳转白屏；
 * 3. 悬停（80ms 防误触）/ 触摸按下（pointerdown）瞬间并行预拉路由 chunk + React Query 数据。
 */

export const routeLoaders = {
  search: () => import('../pages/SearchPage').then(m => ({ default: m.SearchPage })),
  detail: () => import('../pages/DetailPage').then(m => ({ default: m.DetailPage })),
  tmdbDetail: () => import('../pages/TMDBDetailPage').then(m => ({ default: m.TMDBDetailPage })),
  personDetail: () =>
    import('../pages/PersonDetailPage').then(m => ({ default: m.PersonDetailPage })),
  play: () => import('../pages/PlayPage').then(m => ({ default: m.PlayPage })),
  history: () => import('../pages/HistoryPage').then(m => ({ default: m.HistoryPage })),
  favorites: () => import('../pages/FavoritesPage').then(m => ({ default: m.FavoritesPage })),
  settings: () => import('../pages/SettingsPage').then(m => ({ default: m.SettingsPage })),
  liveLobby: () => import('../pages/LiveLobbyPage').then(m => ({ default: m.LiveLobbyPage })),
  liveWatch: () => import('../pages/LiveWatchPage').then(m => ({ default: m.LiveWatchPage })),
  liveDual: () =>
    import('../pages/LiveDualStudioPage').then(m => ({ default: m.LiveDualStudioPage })),
  liveMulti: () => import('../pages/LiveMultiPage').then(m => ({ default: m.LiveMultiPage })),
  liveIptv: () => import('../pages/LiveIptvPage').then(m => ({ default: m.LiveIptvPage })),
  music: () => import('../pages/MusicPage').then(m => ({ default: m.MusicPage })),
} as const;

export type RouteKey = keyof typeof routeLoaders;

const loadedRouteChunks = new Set<RouteKey>();

export function preloadRouteChunk(key: RouteKey): void {
  if (loadedRouteChunks.has(key)) return;
  loadedRouteChunks.add(key);
  void routeLoaders[key]().catch(() => {
    loadedRouteChunks.delete(key);
  });
}

function shouldSkipBackgroundIdlePrefetch(): boolean {
  if (typeof navigator === 'undefined') return false;
  const conn = (
    navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string };
    }
  ).connection;
  if (conn?.saveData) return true;
  if (conn?.effectiveType === '2g' || conn?.effectiveType === 'slow-2g') return true;
  return false;
}

let idlePrefetchStarted = false;

export function scheduleIdleRoutePrefetch(): void {
  if (idlePrefetchStarted || typeof window === 'undefined') return;
  idlePrefetchStarted = true;
  if (shouldSkipBackgroundIdlePrefetch()) return;

  // 按高频访问优先级分两批错峰预热，不抢占首屏海报带宽
  const batch1: RouteKey[] = ['tmdbDetail', 'search', 'history', 'favorites'];
  const batch2: RouteKey[] = ['play', 'liveLobby', 'detail'];

  const scheduleRun = (cb: () => void, delayMs: number) => {
    window.setTimeout(() => {
      const ric = (
        window as Window & {
          requestIdleCallback?: (fn: () => void, opts?: { timeout: number }) => number;
        }
      ).requestIdleCallback;
      if (typeof ric === 'function') {
        ric(cb, { timeout: 2500 });
      } else {
        cb();
      }
    }, delayMs);
  };

  scheduleRun(() => {
    for (const key of batch1) preloadRouteChunk(key);
  }, 1200);

  scheduleRun(() => {
    for (const key of batch2) preloadRouteChunk(key);
  }, 2800);
}

const navPrefetchedAt = new Map<string, number>();

export function prefetchNavTarget(path: string, queryClient: QueryClient): void {
  const now = Date.now();
  const prev = navPrefetchedAt.get(path);
  const canPrefetchData = !prev || now - prev > 15_000;

  if (path === '/live') {
    preloadRouteChunk('liveLobby');
    if (canPrefetchData) {
      navPrefetchedAt.set(path, now);
      void queryClient.prefetchQuery({
        queryKey: ['live', 'categories'],
        queryFn: wrapSwrQuery('live:categories', liveApi.getCategories),
        staleTime: 60 * 60_000,
      });
      void queryClient.prefetchQuery({
        queryKey: ['live', 'recommend', 'all', 'all', 1],
        queryFn: wrapSwrQuery('live:recommend:all:all:1', () =>
          liveApi.getRecommend('all', 'all', 1),
        ),
        staleTime: 25_000,
      });
    }
    return;
  }

  if (path === '/live/iptv') {
    preloadRouteChunk('liveIptv');
    if (canPrefetchData) {
      navPrefetchedAt.set(path, now);
      void queryClient.prefetchQuery({
        queryKey: ['iptv', 'channels', 'all', false],
        queryFn: wrapSwrQuery('iptv:channels:all:0', () =>
          liveApi.getIptvChannels({ httpsOnly: false }),
        ),
        staleTime: 60_000,
      });
    }
    return;
  }

  if (path === '/live/studio') {
    preloadRouteChunk('liveDual');
    return;
  }

  if (path === '/live/multi') {
    preloadRouteChunk('liveMulti');
    return;
  }

  if (path === '/history') {
    preloadRouteChunk('history');
    if (canPrefetchData) {
      navPrefetchedAt.set(path, now);
      void queryClient.prefetchQuery({
        queryKey: ['history'],
        queryFn: wrapSwrQuery('home:history:v2', api.getHistory),
        staleTime: 15_000,
      });
    }
    return;
  }

  if (path === '/favorites') {
    preloadRouteChunk('favorites');
    if (canPrefetchData) {
      navPrefetchedAt.set(path, now);
      void queryClient.prefetchQuery({
        queryKey: ['favorites'],
        queryFn: wrapSwrQuery('home:favorites', () => api.getFavorites()),
        staleTime: 30_000,
      });
    }
    return;
  }

  if (path === '/settings') {
    preloadRouteChunk('settings');
    if (canPrefetchData) {
      navPrefetchedAt.set(path, now);
      void queryClient.prefetchQuery({
        queryKey: ['config'],
        queryFn: api.getConfig,
        staleTime: 30_000,
      });
    }
    return;
  }

  if (path === '/music') {
    preloadRouteChunk('music');
    if (canPrefetchData) {
      navPrefetchedAt.set(path, now);
      void queryClient.prefetchQuery({
        queryKey: ['music', 'home'],
        queryFn: musicApi.getHome,
        staleTime: 60_000,
      });
    }
    return;
  }

  if (path === '/search') {
    preloadRouteChunk('search');
  }
}

export function prefetchTmdbDetail(
  queryClient: QueryClient,
  mediaType: TMDBMediaType,
  tmdbId: number,
  season = 1,
): void {
  preloadRouteChunk('tmdbDetail');
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) return;
  const effectiveSeason = mediaType === 'tv' ? Math.max(1, season) : 1;
  void queryClient.prefetchQuery({
    queryKey: ['tmdb', 'detail', mediaType, tmdbId, effectiveSeason],
    queryFn: () => api.tmdbDetail(mediaType, tmdbId, effectiveSeason),
    staleTime: 10 * 60_000,
  });
}

export function prefetchPersonDetail(queryClient: QueryClient, personId: number): void {
  preloadRouteChunk('personDetail');
  if (!Number.isFinite(personId) || personId <= 0) return;
  void queryClient.prefetchQuery({
    queryKey: ['tmdb', 'person', personId],
    queryFn: () => api.tmdbPerson(personId),
    staleTime: 10 * 60_000,
  });
}

export function prefetchSpiderDetail(
  queryClient: QueryClient,
  siteKey: string,
  vodId: string,
  tmdbContext?: { tmdbType: TMDBMediaType; tmdbId: number; season?: number },
): void {
  preloadRouteChunk('detail');
  if (!siteKey || !vodId) return;
  void queryClient.prefetchQuery({
    queryKey: tmdbContext
      ? [
          'spider',
          'detail',
          siteKey,
          vodId,
          tmdbContext.tmdbType,
          tmdbContext.tmdbId,
          tmdbContext.tmdbType === 'tv' ? (tmdbContext.season ?? 1) : '',
        ]
      : ['spider', 'detail', siteKey, vodId],
    queryFn: () => api.spiderDetail(siteKey, vodId, tmdbContext),
    staleTime: 60_000,
  });
}

export function prefetchPlayFromHistory(
  queryClient: QueryClient,
  item: {
    siteKey: string;
    vodId: string;
    tmdbType?: TMDBMediaType;
    tmdbId?: number;
    tmdbSeason?: number;
  },
): void {
  preloadRouteChunk('play');
  if (!item.siteKey || !item.vodId) return;
  const tmdbContext =
    item.tmdbType && item.tmdbId
      ? {
          tmdbType: item.tmdbType,
          tmdbId: item.tmdbId,
          season: item.tmdbType === 'tv' ? (item.tmdbSeason ?? 1) : 1,
        }
      : undefined;
  void queryClient.prefetchQuery({
    queryKey: [
      'spider',
      'detail',
      item.siteKey,
      item.vodId,
      tmdbContext?.tmdbType ?? '',
      tmdbContext?.tmdbId ?? '',
      tmdbContext?.tmdbType === 'tv' ? tmdbContext.season : '',
    ],
    queryFn: () => api.spiderDetail(item.siteKey, item.vodId, tmdbContext),
    staleTime: 60_000,
  });
  if (tmdbContext) {
    prefetchTmdbDetail(queryClient, tmdbContext.tmdbType, tmdbContext.tmdbId, tmdbContext.season);
  }
}

export function prefetchLiveWatchRoom(
  queryClient: QueryClient,
  platform: LivePlatform,
  roomId: string,
): void {
  preloadRouteChunk('liveWatch');
  if (!platform || !roomId) return;
  void queryClient.prefetchQuery({
    queryKey: ['live', 'resolve', platform, roomId, undefined, ''],
    queryFn: () => liveApi.resolveRoom(platform, roomId, undefined, undefined),
    staleTime: 10_000,
  });
}

// 豆瓣卡片 → TMDB 映射缓存（悬停静默匹配，点击 0ms 直达详情页）
interface DoubanTmdbMapping {
  mediaType: TMDBMediaType;
  tmdbID: number;
  season?: number;
}

const doubanMatchInFlight = new Map<string, Promise<DoubanTmdbMapping | null>>();

function doubanMatchCacheKey(vodName: string, year?: string, inferredTv?: boolean): string {
  return `douban:match:${vodName.trim()}|${year || ''}|${inferredTv ? 'tv' : 'mv'}`;
}

export function getCachedDoubanMatch(
  vodName: string,
  year?: string,
  inferredTv?: boolean,
): DoubanTmdbMapping | null {
  const hit = readSwrCache<DoubanTmdbMapping | null>(
    doubanMatchCacheKey(vodName, year, inferredTv),
    7 * 24 * 3600_000,
  );
  return hit?.data ?? null;
}

export function resolveDoubanMatchCached(
  input: { vodName: string; year?: string; inferredTv: boolean },
  queryClient?: QueryClient,
): Promise<DoubanTmdbMapping | null> {
  const key = doubanMatchCacheKey(input.vodName, input.year, input.inferredTv);
  const cached = readSwrCache<DoubanTmdbMapping | null>(key, 7 * 24 * 3600_000);
  if (cached) {
    if (cached.data && queryClient) {
      prefetchTmdbDetail(
        queryClient,
        cached.data.mediaType,
        cached.data.tmdbID,
        cached.data.season ?? 1,
      );
    }
    return Promise.resolve(cached.data);
  }

  const existing = doubanMatchInFlight.get(key);
  if (existing) return existing;

  const task = api
    .matchTmdb({
      siteKey: 'douban',
      vodName: input.vodName,
      year: input.year,
      episodeCount: input.inferredTv ? 2 : 1,
      episodeNames: [],
    })
    .then(res => {
      const meta: VodMetadata | null = res.metadata;
      if (!meta) {
        writeSwrCache<DoubanTmdbMapping | null>(key, null);
        return null;
      }
      const mapped: DoubanTmdbMapping = {
        mediaType: meta.mediaType,
        tmdbID: meta.tmdbID,
        season: meta.mediaType === 'tv' ? meta.season : undefined,
      };
      writeSwrCache(key, mapped);
      // 顺带把已拿到的完整 VodMetadata 直接塞进 React Query 缓存，点击跳转直接 0ms 出详情！
      if (queryClient) {
        const s = meta.mediaType === 'tv' ? Math.max(1, meta.season ?? 1) : 1;
        queryClient.setQueryData(['tmdb', 'detail', meta.mediaType, meta.tmdbID, s], {
          metadata: meta,
        });
        preloadRouteChunk('tmdbDetail');
      }
      return mapped;
    })
    .catch(() => null)
    .finally(() => {
      if (doubanMatchInFlight.get(key) === task) {
        doubanMatchInFlight.delete(key);
      }
    });

  doubanMatchInFlight.set(key, task);
  return task;
}

/**
 * 防误触悬停意图调度器：
 * - 鼠标悬停满 delayMs（默认 85ms）才触发预加载，快速扫过海报网格零浪费请求；
 * - 手指按下/鼠标按下（onPointerDown）立即触发，为点击跳转争取 60~150ms 提前量。
 */
const hoverTimers = new WeakMap<EventTarget, number>();

export function scheduleHoverIntent(
  target: EventTarget | null,
  action: () => void,
  delayMs = 85,
): void {
  if (!target || typeof window === 'undefined') {
    action();
    return;
  }
  const prev = hoverTimers.get(target);
  if (prev !== undefined) window.clearTimeout(prev);
  const timer = window.setTimeout(() => {
    hoverTimers.delete(target);
    action();
  }, delayMs);
  hoverTimers.set(target, timer);
}

export function cancelHoverIntent(target: EventTarget | null): void {
  if (!target || typeof window === 'undefined') return;
  const prev = hoverTimers.get(target);
  if (prev !== undefined) {
    window.clearTimeout(prev);
    hoverTimers.delete(target);
  }
}
