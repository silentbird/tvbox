import { setCachedRouteProbe, type HlsProbeResult } from './clientHlsProbe';
import type {
  AIMatchSettings,
  BackupImportResult,
  CategoryContent,
  ConfigResponse,
  ConfigSummary,
  DanmakuAutoMatchResponse,
  DanmakuItem,
  DanmakuSearchAnime,
  DanmakuSettings,
  DoubanFilterParams,
  ExternalRatingsResponse,
  FavoriteItem,
  HomeContent,
  JarBridgeSettings,
  JarBridgeStatus,
  MediaProbeInfo,
  MovieItem,
  PlayResolveResponse,
  RatingsSettingsResponse,
  SearchGroup,
  ShortsListResponse,
  ShortsOverviewResponse,
  SiteCleanAction,
  SiteHealthOverview,
  SiteHealthRecord,
  SitePrefs,
  SiteProbeJobSummary,
  SiteProbeMode,
  SiteProbeScheduleStatus,
  SiteProbeScope,
  SiteScopeCounts,
  SiteSearchPolicy,
  SkipConfig,
  SourceStoreEntry,
  SystemInfo,
  TMDBDiscoverCategory,
  TMDBEpisode,
  TMDBFilterParams,
  TMDBMediaType,
  OnlineSubtitleSearchResponse,
  PanSouSettings,
  ExpandScanInfo,
  SubtitleLangFilter,
  SubtitleProviderId,
  TMDBPersonDetail,
  TMDBPersonSearchItem,
  TMDBSearchItem,
  TMDBSettingsResponse,
  VodInfo,
  VodMetadata,
  WatchHistoryItem,
  WatchStatus,
  WatchStatusSettings,
  WatchlistCounts,
  WatchlistUpdateInfo,
} from './types';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase();
  const body =
    init?.body !== undefined
      ? init.body
      : method === 'POST' || method === 'PUT' || method === 'PATCH'
        ? '{}'
        : undefined;
  const res = await fetch(url, {
    ...init,
    credentials: 'include',
    body,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });

  if (!res.ok) {
    let message = `请求失败 (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) message = data.error;
    } catch {
      // ignore
    }
    const err = new Error(message) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }

  return res.json() as Promise<T>;
}

export function proxyImageUrl(url?: string): string | undefined {
  if (!url) return undefined;
  if (url.startsWith('/')) return url;
  return `/api/proxy/image?url=${encodeURIComponent(url)}`;
}

export function tmdbImageUrl(
  imageBase: string | undefined,
  imgPath: string | undefined,
  size: 'w154' | 'w185' | 'w300' | 'w342' | 'w500' | 'w780' | 'w1280' | 'original' = 'w500',
): string | undefined {
  if (!imgPath) return undefined;
  const base = (imageBase || 'https://image.tmdb.org').replace(/\/+$/, '');
  return proxyImageUrl(`${base}/t/p/${size}${imgPath}`);
}

export function reportSiteQualitySample(_sample: {
  siteKey: string;
  siteName?: string;
  tier: number;
  label: string | null;
  latencyMs?: number;
}): void {
  // 站点健康度仅由设置页健康体检更新，日常看片/选源筛选不再回写站点健康度
}

const preconnectedOrigins = new Set<string>();
const prefetchedPlayKeys = new Map<string, number>();
const PLAY_PREFETCH_CLIENT_TTL_MS = 4 * 60_000;

export function preconnectOrigin(rawUrlOrOrigin: string | undefined): void {
  if (!rawUrlOrOrigin || typeof document === 'undefined') return;
  try {
    const u = new URL(rawUrlOrOrigin);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
    if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') return;
    const origin = u.origin;
    if (preconnectedOrigins.has(origin) || preconnectedOrigins.size >= 24) return;
    preconnectedOrigins.add(origin);

    const head = document.head;
    if (!head) return;
    const pre = document.createElement('link');
    pre.rel = 'preconnect';
    pre.href = origin;
    pre.crossOrigin = 'anonymous';
    head.appendChild(pre);

    const dns = document.createElement('link');
    dns.rel = 'dns-prefetch';
    dns.href = origin;
    head.appendChild(dns);
  } catch {
    // ignore invalid url
  }
}

export interface ShellReleaseAsset {
  platform: 'android' | 'ios' | 'windows' | 'macos' | 'macosX64';
  version: string;
  fileName: string;
  downloadUrl: string;
  sizeBytes: number;
  updatedAt: string;
}

export interface ShellLatestReleaseInfo {
  repo: string;
  tagName: string;
  releaseUrl: string;
  releaseTitle: string;
  releaseNotes: string;
  publishedAt: string;
  defaultMirrorPrefix: string;
  checkedAt: number;
  platforms: Partial<
    Record<'android' | 'ios' | 'windows' | 'macos' | 'macosX64', ShellReleaseAsset>
  >;
}

export const api = {
  // Auth & Branding
  authStatus: () =>
    request<{ passwordEnabled: boolean; authenticated: boolean; siteName: string }>('/api/auth/status'),
  updateSiteBranding: (siteName: string) =>
    request<{ siteName: string }>('/api/site/branding', {
      method: 'POST',
      body: JSON.stringify({ siteName }),
    }),
  login: (password: string) =>
    request<{ ok: boolean }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  // System & Config
  systemInfo: () => request<SystemInfo>('/api/system/info'),
  getConfigSummary: () => request<ConfigSummary>('/api/config/summary'),
  getConfig: () => request<ConfigResponse>('/api/config'),
  loadConfig: (url: string, mode: 'replace' | 'merge' = 'replace') =>
    request<ConfigResponse>('/api/config/load', {
      method: 'POST',
      body: JSON.stringify({ url, mode }),
    }),
  addSubscriptions: (payload: { entries?: Array<{ url: string; name?: string }>; urlsText?: string }) =>
    request<{
      results: Array<{
        id: string;
        url: string;
        name: string;
        ok: boolean;
        siteCount: number;
        executableCount: number;
        sourceType?: string;
        error?: string;
      }>;
      config: ConfigResponse;
    }>('/api/config/subscriptions', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  toggleSubscription: (id: string, enabled: boolean) =>
    request<ConfigResponse>(`/api/config/subscriptions/${encodeURIComponent(id)}/toggle`, {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    }),
  syncSubscription: (id: string) =>
    request<ConfigResponse>(`/api/config/subscriptions/${encodeURIComponent(id)}/sync`, {
      method: 'POST',
    }),
  syncAllSubscriptions: () =>
    request<{
      results: Array<{ id: string; name: string; ok: boolean; error?: string }>;
      config: ConfigResponse;
    }>('/api/config/subscriptions/sync-all', {
      method: 'POST',
    }),
  removeSubscription: (id: string) =>
    request<ConfigResponse>(`/api/config/subscriptions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  exportUnifiedSourcesUrl: () => '/api/config/unified/export',

  // Android JAR Bridge
  getJarBridgeStatus: () => request<JarBridgeStatus>('/api/jar-bridge/status'),
  updateJarBridgeSettings: (patch: Partial<JarBridgeSettings>) =>
    request<JarBridgeStatus>('/api/jar-bridge/settings', {
      method: 'POST',
      body: JSON.stringify(patch),
    }),
  startJarBridge: () =>
    request<JarBridgeStatus>('/api/jar-bridge/start', {
      method: 'POST',
    }),
  stopJarBridge: () =>
    request<JarBridgeStatus>('/api/jar-bridge/stop', {
      method: 'POST',
    }),
  syncJarBridgePanCookies: () =>
    request<{ synced: boolean; providers: string[] }>('/api/jar-bridge/sync-pan-cookies', {
      method: 'POST',
    }),
  setCurrentSite: (siteKey: string | null) =>
    request<ConfigResponse>('/api/config/site', {
      method: 'POST',
      body: JSON.stringify({ siteKey }),
    }),
  removeApiHistory: (url: string) =>
    request<{ apiHistory: string[] }>(`/api/config/history?url=${encodeURIComponent(url)}`, {
      method: 'DELETE',
    }),
  clearApiHistory: () =>
    request<{ apiHistory: string[] }>('/api/config/history?all=1', {
      method: 'DELETE',
    }),

  // Douban
  doubanCategories: () => request<{ categories: Array<{ id: string; name: string }> }>('/api/douban/categories'),
  doubanList: (category: string, page = 1) =>
    request<{ items: MovieItem[] }>(
      `/api/douban/list?category=${encodeURIComponent(category)}&page=${page}`,
    ),
  filterDouban: (params: DoubanFilterParams) => {
    const sp = new URLSearchParams();
    if (params.form) sp.set('form', params.form);
    if (params.genres && params.genres.length > 0) sp.set('genres', params.genres.join(','));
    if (params.region) sp.set('region', params.region);
    if (params.year) sp.set('year', params.year);
    if (params.minRating && params.minRating > 0) sp.set('minRating', String(params.minRating));
    if (params.sortBy) sp.set('sortBy', params.sortBy);
    if (params.page && params.page > 1) sp.set('page', String(params.page));
    return request<{ items: MovieItem[]; page: number; hasMore: boolean }>(
      `/api/douban/filter?${sp.toString()}`,
    );
  },

  // 短剧预聚合与题材分页
  getShortsOverview: (refresh = false) =>
    request<ShortsOverviewResponse>(
      refresh ? '/api/shorts/overview?refresh=1' : '/api/shorts/overview',
    ),
  getShortsList: (siteKey: string, typeId: string, page = 1) => {
    const sp = new URLSearchParams({
      siteKey,
      typeId,
      page: String(page),
    });
    return request<ShortsListResponse>(`/api/shorts/list?${sp.toString()}`);
  },

  // Spider
  spiderHome: (siteKey: string) =>
    request<HomeContent>(`/api/spider/home?siteKey=${encodeURIComponent(siteKey)}`),
  spiderCategory: (siteKey: string, tid: string, page = 1, extend: Record<string, string> = {}) => {
    const params = new URLSearchParams({
      siteKey,
      tid,
      page: String(page),
    });
    if (Object.keys(extend).length > 0) {
      params.set('extend', JSON.stringify(extend));
    }
    return request<CategoryContent>(`/api/spider/category?${params.toString()}`);
  },
  spiderDetail: (
    siteKey: string,
    id: string,
    hint?: { tmdbType?: TMDBMediaType | null; tmdbId?: number | null; season?: number },
  ) => {
    const params = new URLSearchParams({ siteKey, id });
    if (hint?.tmdbType && hint?.tmdbId) {
      params.set('tmdbType', hint.tmdbType);
      params.set('tmdbId', String(hint.tmdbId));
      if (hint.tmdbType === 'tv' && hint.season) {
        params.set('season', String(hint.season));
      }
    }
    return request<{
      info: VodInfo;
      favorited: boolean;
      favorite: FavoriteItem | null;
      history: WatchHistoryItem | null;
      fromCache?: boolean;
      cacheDate?: number;
      liveError?: string;
    }>(`/api/spider/detail?${params.toString()}`);
  },
  spiderSearch: (keyword: string, siteKey?: string, page = 1) => {
    const params = new URLSearchParams({ keyword, page: String(page) });
    if (siteKey) params.set('siteKey', siteKey);
    return request<{ groups: SearchGroup[] }>(`/api/spider/search?${params.toString()}`);
  },
  searchHistory: () => request<{ items: string[] }>('/api/search/history'),
  clearSearchHistory: () => request<{ items: string[] }>('/api/search/history', { method: 'DELETE' }),

  // Play & Transcode
  resolvePlay: (
    siteKey: string,
    flag: string,
    id: string,
    probe = false,
    parseName?: string,
    forceRefresh = false,
  ) =>
    request<PlayResolveResponse>('/api/spider/play', {
      method: 'POST',
      body: JSON.stringify({
        siteKey,
        flag,
        id,
        probe,
        ...(parseName ? { parseName } : {}),
        ...(forceRefresh ? { forceRefresh: true } : {}),
      }),
    }),
  prefetchPlay: (siteKey: string, flag: string, id: string, parseName?: string) => {
    if (!siteKey || !id) return Promise.resolve({ ok: false, origin: '' });
    const key = `${siteKey}\u0000${flag}\u0000${id}\u0000${parseName ?? ''}`;
    const prevAt = prefetchedPlayKeys.get(key);
    const now = Date.now();
    if (prevAt && now - prevAt < PLAY_PREFETCH_CLIENT_TTL_MS) {
      return Promise.resolve({ ok: true, origin: '' });
    }
    if (prefetchedPlayKeys.size >= 120) {
      const oldest = prefetchedPlayKeys.keys().next().value;
      if (oldest) prefetchedPlayKeys.delete(oldest);
    }
    prefetchedPlayKeys.set(key, now);
    return request<{ ok: boolean; origin: string }>('/api/spider/play/prefetch', {
      method: 'POST',
      body: JSON.stringify({ siteKey, flag, id, ...(parseName ? { parseName } : {}) }),
    })
      .then(res => {
        if (res.ok && res.origin) {
          preconnectOrigin(res.origin);
        } else if (!res.ok) {
          prefetchedPlayKeys.delete(key);
        }
        return res;
      })
      .catch(() => {
        prefetchedPlayKeys.delete(key);
        return { ok: false, origin: '' };
      });
  },
  probeSpiderRoutes: (
    targets: Array<{
      siteKey: string;
      siteName?: string;
      routes: Array<{ flag: string; url: string }>;
    }>,
  ) =>
    request<{
      results: Array<{
        siteKey: string;
        flag: string;
        url: string;
        probe: HlsProbeResult;
      }>;
    }>('/api/spider/probe-routes', {
      method: 'POST',
      body: JSON.stringify({ targets }),
    }).then(res => {
      for (const item of res.results ?? []) {
        setCachedRouteProbe(item.siteKey, item.flag, item.url, item.probe);
      }
      return res;
    }),
  probePlay: (sessionId: string) =>
    request<MediaProbeInfo>(`/api/play/${encodeURIComponent(sessionId)}/probe`),
  startTranscode: (
    sessionId: string,
    mode: 'remux' | 'videotoolbox' | 'software',
    startTime = 0,
    audioTrack?: number,
  ) =>
    request<{ jobId: string; playlistUrl: string; mode: string }>(
      `/api/play/${encodeURIComponent(sessionId)}/transcode`,
      {
        method: 'POST',
        body: JSON.stringify({ mode, startTime, audioTrack }),
      },
    ),
  stopTranscode: (jobId: string) =>
    request<{ ok: boolean }>(`/api/transcode/${encodeURIComponent(jobId)}`, { method: 'DELETE' }),

  // History & Favorites
  getShellLatestRelease: (force = false) =>
    request<ShellLatestReleaseInfo>(`/api/shell/latest-release${force ? '?force=1' : ''}`),
  getHistory: () => request<{ items: WatchHistoryItem[] }>('/api/history'),
  saveHistory: (payload: Omit<WatchHistoryItem, 'id' | 'updatedAt'>) =>
    request<{ item: WatchHistoryItem }>('/api/history', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteHistory: (id: string) =>
    request<{ ok: boolean }>(`/api/history/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  clearHistory: () => request<{ ok: boolean }>('/api/history', { method: 'DELETE' }),

  getFavorites: (params?: { status?: WatchStatus; mediaType?: TMDBMediaType }) => {
    const sp = new URLSearchParams();
    if (params?.status) sp.set('status', params.status);
    if (params?.mediaType) sp.set('mediaType', params.mediaType);
    const qs = sp.toString();
    return request<{ items: FavoriteItem[]; counts: WatchlistCounts }>(
      `/api/favorites${qs ? `?${qs}` : ''}`,
    );
  },
  upsertFavorite: (payload: {
    siteKey: string;
    siteName?: string;
    vodId: string;
    vodName: string;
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
  }) =>
    request<{ item: FavoriteItem; counts: WatchlistCounts }>('/api/favorites', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateFavorite: (
    id: string,
    patch: {
      status?: WatchStatus;
      personalRating?: number | null;
      note?: string | null;
      totalEpisodes?: number | null;
      tmdbSeason?: number;
    },
  ) =>
    request<{ item: FavoriteItem; counts: WatchlistCounts }>(
      `/api/favorites/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    ),
  toggleFavorite: (
    payload: Omit<FavoriteItem, 'id' | 'createdAt' | 'updatedAt' | 'status'> & {
      status?: WatchStatus;
    },
  ) =>
    request<{ favorited: boolean; item?: FavoriteItem }>('/api/favorites/toggle', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteFavorite: (id: string) =>
    request<{ ok: boolean; counts: WatchlistCounts }>(`/api/favorites/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  getWatchStatusSettings: () => request<WatchStatusSettings>('/api/watchlist/settings'),
  updateWatchStatusSettings: (patch: Partial<WatchStatusSettings>) =>
    request<WatchStatusSettings>('/api/watchlist/settings', {
      method: 'POST',
      body: JSON.stringify(patch),
    }),
  getWatchlistUpdates: () =>
    request<{ updates: Record<string, WatchlistUpdateInfo> }>('/api/watchlist/updates'),

  // TMDB
  getTmdbSettings: () => request<TMDBSettingsResponse>('/api/tmdb/settings'),
  updateTmdbSettings: (
    patch: Partial<{ enabled: boolean; apiKey: string; proxy: string; language: 'zh-CN' | 'zh-TW' | 'en-US' }>,
  ) =>
    request<TMDBSettingsResponse>('/api/tmdb/settings', {
      method: 'POST',
      body: JSON.stringify(patch),
    }),
  testTmdb: () => request<{ ok: boolean; imageBase: string }>('/api/tmdb/test', { method: 'POST' }),
  clearTmdbCache: () => request<{ ok: boolean; cachedCount: number }>('/api/tmdb/cache', { method: 'DELETE' }),

  // Multi-platform External Ratings
  getExternalRatings: (params: {
    mediaType?: TMDBMediaType;
    tmdbId?: number;
    imdbId?: string;
    title: string;
    originalTitle?: string;
    year?: string;
    genres?: string[];
    genreIds?: number[];
    originalLanguage?: string;
    force?: boolean;
  }) => {
    const sp = new URLSearchParams();
    if (params.mediaType) sp.set('type', params.mediaType);
    if (params.tmdbId) sp.set('tmdbId', String(params.tmdbId));
    if (params.imdbId) sp.set('imdbId', params.imdbId);
    if (params.title) sp.set('title', params.title);
    if (params.originalTitle) sp.set('originalTitle', params.originalTitle);
    if (params.year) sp.set('year', params.year);
    if (params.genres && params.genres.length > 0) sp.set('genres', params.genres.join(','));
    if (params.genreIds && params.genreIds.length > 0) sp.set('genreIds', params.genreIds.join(','));
    if (params.originalLanguage) sp.set('originalLanguage', params.originalLanguage);
    if (params.force) sp.set('force', '1');
    return request<ExternalRatingsResponse>(`/api/ratings?${sp.toString()}`);
  },
  getRatingsSettings: () => request<RatingsSettingsResponse>('/api/ratings/settings'),
  updateRatingsSettings: (
    patch: Partial<{ enabled: boolean; omdbApiKey: string; mdblistApiKey: string }>,
  ) =>
    request<RatingsSettingsResponse>('/api/ratings/settings', {
      method: 'POST',
      body: JSON.stringify(patch),
    }),
  clearRatingsCache: () =>
    request<{ ok: boolean; cachedCount: number }>('/api/ratings/cache', { method: 'DELETE' }),
  searchTmdb: (q: string) =>
    request<{
      items: TMDBSearchItem[];
      people: TMDBPersonSearchItem[];
      parsedQuery: string;
      season: number | null;
    }>(`/api/tmdb/search?q=${encodeURIComponent(q)}`),
  tmdbPerson: (id: number) =>
    request<{ person: TMDBPersonDetail }>(`/api/tmdb/person?id=${id}`),
  discoverTmdb: (category: TMDBDiscoverCategory, page = 1) =>
    request<{ items: TMDBSearchItem[]; page: number; totalPages: number; totalResults?: number }>(
      `/api/tmdb/discover?category=${encodeURIComponent(category)}&page=${page}`,
    ),
  filterTmdb: (params: TMDBFilterParams) => {
    const sp = new URLSearchParams();
    sp.set('mediaType', params.mediaType);
    if (params.genres && params.genres.length > 0) sp.set('genres', params.genres.join(','));
    if (params.region) sp.set('region', params.region);
    if (params.year) sp.set('year', params.year);
    if (params.minRating && params.minRating > 0) sp.set('minRating', String(params.minRating));
    if (params.sortBy) sp.set('sortBy', params.sortBy);
    if (params.maxVotes && params.maxVotes > 0) sp.set('maxVotes', String(params.maxVotes));
    if (params.page && params.page > 1) sp.set('page', String(params.page));
    return request<{ items: TMDBSearchItem[]; page: number; totalPages: number; totalResults?: number }>(
      `/api/tmdb/discover/filter?${sp.toString()}`,
    );
  },
  getSkipConfig: (key: string) =>
    request<SkipConfig>(`/api/player/skip?key=${encodeURIComponent(key)}`),
  saveSkipConfig: (key: string, patch: Partial<SkipConfig>) =>
    request<SkipConfig>('/api/player/skip', {
      method: 'POST',
      body: JSON.stringify({ key, ...patch }),
    }),
  tmdbDetail: (type: TMDBMediaType, id: number, season = 1) =>
    request<{ metadata: VodMetadata }>(
      `/api/tmdb/detail?type=${encodeURIComponent(type)}&id=${id}&season=${season}`,
    ),
  batchSpiderDetails: (targets: Array<{ siteKey: string; vodId: string }>) =>
    request<{
      results: Array<{ siteKey: string; siteName: string; vodId: string; info: VodInfo }>;
    }>('/api/spider/details/batch', {
      method: 'POST',
      body: JSON.stringify({ targets }),
    }),
  matchTmdb: (payload: {
    siteKey: string;
    vodName: string;
    year?: string;
    episodeCount: number;
    episodeNames: string[];
    season?: number;
  }) =>
    request<{ metadata: VodMetadata | null; matchedEpisodes: Array<TMDBEpisode | null> }>(
      '/api/tmdb/match',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
  overrideTmdb: (payload: {
    siteKey: string;
    vodName: string;
    mediaType: TMDBMediaType | null;
    tmdbID: number | null;
  }) =>
    request<{ ok: boolean }>('/api/tmdb/override', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getEpisodeOverrides: (groupKey: string) =>
    request<{ overrides: Record<string, string> }>(
      `/api/tmdb/episodes/overrides?key=${encodeURIComponent(groupKey)}`,
    ),
  setEpisodeOverride: (groupKey: string, episodeName: string, ref: string | null) =>
    request<{ overrides: Record<string, string> }>('/api/tmdb/episodes/override', {
      method: 'POST',
      body: JSON.stringify({ groupKey, episodeName, ref }),
    }),

  getAiMatchSettings: () => request<AIMatchSettings>('/api/tmdb/ai/settings'),
  updateAiMatchSettings: (patch: Partial<AIMatchSettings>) =>
    request<AIMatchSettings>('/api/tmdb/ai/settings', {
      method: 'POST',
      body: JSON.stringify(patch),
    }),
  testAiMatch: () =>
    request<{ ok: boolean; model: string; latencyMs: number }>('/api/tmdb/ai/test', {
      method: 'POST',
    }),
  clearAiCache: () =>
    request<{ ok: boolean; cachedCount: number }>('/api/tmdb/ai/cache', {
      method: 'DELETE',
    }),

  // Danmaku
  getDanmakuSettings: () => request<DanmakuSettings>('/api/danmaku/settings'),
  updateDanmakuSettings: (patch: Partial<DanmakuSettings>) =>
    request<DanmakuSettings>('/api/danmaku/settings', {
      method: 'POST',
      body: JSON.stringify(patch),
    }),
  testDanmakuSource: (payload: { sourceId?: string; apiBase?: string }) =>
    request<{ ok: boolean; latencyMs: number; animeCount: number; message: string }>(
      '/api/danmaku/test',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
  setDanmakuBinding: (
    key: string,
    binding: {
      providerId: string;
      providerLabel: string;
      animeId: string;
      animeTitle: string;
    } | null,
  ) =>
    request<{ ok: boolean; bindingCount: number }>('/api/danmaku/binding', {
      method: 'POST',
      body: JSON.stringify({ key, binding }),
    }),
  clearDanmakuBindings: () =>
    request<{ ok: boolean; bindingCount: number }>('/api/danmaku/bindings', {
      method: 'DELETE',
    }),
  fetchDanmakuUrl: (url: string) =>
    request<{ items: DanmakuItem[]; count: number }>(
      `/api/danmaku/fetch?url=${encodeURIComponent(url)}`,
    ),
  searchDanmaku: (keyword: string, episode?: string, sourceId?: string) => {
    const params = new URLSearchParams({ keyword });
    if (episode) params.set('episode', episode);
    if (sourceId) params.set('sourceId', sourceId);
    return request<{ animes: DanmakuSearchAnime[] }>(`/api/danmaku/search?${params.toString()}`);
  },
  fetchDanmakuEpisode: (episodeId: string, providerId?: string) => {
    const params = new URLSearchParams();
    if (providerId) params.set('providerId', providerId);
    const qs = params.toString();
    return request<{ items: DanmakuItem[]; count: number }>(
      `/api/danmaku/episode/${encodeURIComponent(episodeId)}${qs ? `?${qs}` : ''}`,
    );
  },
  autoDanmaku: (opts: {
    title: string;
    mgtvVideo?: string;
    episode?: string;
    episodeTitle?: string;
    tmdbTitle?: string;
    originalTitle?: string;
    year?: string;
    season?: number;
    episodeNumber?: number;
    mediaType?: TMDBMediaType;
    episodeCount?: number;
    bindingKey?: string;
    sourceId?: string;
    ignoreBinding?: boolean;
  }) => {
    const params = new URLSearchParams({ title: opts.title });
    if (opts.episode) params.set('episode', opts.episode);
    if (opts.episodeTitle) params.set('episodeTitle', opts.episodeTitle);
    if (opts.mgtvVideo) params.set('mgtvVideo', opts.mgtvVideo);
    if (opts.tmdbTitle) params.set('tmdbTitle', opts.tmdbTitle);
    if (opts.originalTitle) params.set('originalTitle', opts.originalTitle);
    if (opts.year) params.set('year', opts.year);
    if (opts.season !== undefined) params.set('season', String(opts.season));
    if (opts.episodeNumber !== undefined) params.set('episodeNumber', String(opts.episodeNumber));
    if (opts.mediaType) params.set('mediaType', opts.mediaType);
    if (opts.episodeCount !== undefined) params.set('episodeCount', String(opts.episodeCount));
    if (opts.bindingKey) params.set('bindingKey', opts.bindingKey);
    if (opts.sourceId) params.set('sourceId', opts.sourceId);
    if (opts.ignoreBinding) params.set('ignoreBinding', '1');
    return request<DanmakuAutoMatchResponse>(`/api/danmaku/auto?${params.toString()}`);
  },

  // Site Management & Health
  updateSitePrefs: (patch: Partial<SitePrefs>) =>
    request<SitePrefs & { snapshot: ConfigResponse }>('/api/sites/prefs', {
      method: 'POST',
      body: JSON.stringify(patch),
    }),
  getSiteHealth: (slowMs?: number) =>
    request<{
      overview: SiteHealthOverview;
      records: Record<string, SiteHealthRecord>;
      probeJob: SiteProbeJobSummary;
      searchPolicy: SiteSearchPolicy;
      schedule: SiteProbeScheduleStatus;
      scopeCounts: SiteScopeCounts;
    }>(slowMs ? `/api/sites/health?slowMs=${slowMs}` : '/api/sites/health'),
  startSiteProbe: (params?: {
    mode?: SiteProbeMode;
    scope?: SiteProbeScope;
    keyword?: string;
  }) =>
    request<{ job: SiteProbeJobSummary }>('/api/sites/probe/start', {
      method: 'POST',
      body: JSON.stringify(params ?? {}),
    }),
  cancelSiteProbe: () =>
    request<{ job: SiteProbeJobSummary }>('/api/sites/probe/cancel', {
      method: 'POST',
      body: '{}',
    }),
  cleanSites: (payload: {
    action: SiteCleanAction;
    maxLatencyMs?: number;
    topN?: number;
    keys?: string[];
  }) =>
    request<{
      affectedCount: number;
      message: string;
      prefs: SitePrefs;
      snapshot: ConfigResponse;
      overview: SiteHealthOverview;
      records: Record<string, SiteHealthRecord>;
    }>('/api/sites/clean', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Backup & Restore
  importBackup: (data: unknown, mode: 'merge' | 'replace') =>
    request<BackupImportResult>('/api/backup/import', {
      method: 'POST',
      body: JSON.stringify({ data, mode }),
    }),
  matchEpisodesWithAi: (payload: {
    groupKey: string;
    title: string;
    names: string[];
    tmdbType: TMDBMediaType;
    tmdbID: number;
    season: number;
  }) =>
    request<{ matches: Record<string, string> }>('/api/tmdb/ai/match', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getSourceCache: (type: TMDBMediaType, id: number) =>
    request<{ entry: SourceStoreEntry | null }>(
      `/api/tmdb/sources/cache?type=${encodeURIComponent(type)}&id=${id}`,
    ),
  saveSourceCache: (
    type: TMDBMediaType,
    id: number,
    entry: SourceStoreEntry,
    mergeSeasons = false,
  ) =>
    request<{ entry: SourceStoreEntry }>('/api/tmdb/sources/cache', {
      method: 'POST',
      body: JSON.stringify({ type, id, entry, mergeSeasons }),
    }),
  saveSourceSelection: (
    type: TMDBMediaType,
    id: number,
    seasonKey: string,
    selection: { sourceId: string; flagIdx: number },
  ) =>
    request<{ ok: boolean }>('/api/tmdb/sources/cache/selection', {
      method: 'PATCH',
      body: JSON.stringify({ type, id, seasonKey, selection }),
    }),
  getActiveTmdbScans: () =>
    request<{ jobs: TmdbScanJobSummary[] }>('/api/tmdb/scan/active'),
  getTmdbScanStatus: (type: TMDBMediaType, id: number) =>
    request<{ job: TmdbScanJobSummary | null }>(
      `/api/tmdb/scan/status?type=${encodeURIComponent(type)}&id=${encodeURIComponent(String(id))}`,
    ),
  getTmdbExpandInfo: () => request<ExpandScanInfo>('/api/tmdb/scan/expand-info'),
  startTmdbScan: (params: {
    type: TMDBMediaType;
    id: number;
    season: number;
    title: string;
    keyword: string;
    extraKeywords?: string[];
    includePage2?: boolean;
    mode: 'full' | 'jar' | 'deep' | 'supplement';
    tier?: 'curated' | 'rest' | 'full';
    force?: boolean;
  }) =>
    request<{ job: TmdbScanJobSummary }>('/api/tmdb/scan/start', {
      method: 'POST',
      body: JSON.stringify(params),
    }),
  cancelTmdbScan: (workKey: string) =>
    request<{ ok: boolean }>('/api/tmdb/scan/cancel', {
      method: 'POST',
      body: JSON.stringify({ workKey }),
    }),

  // PanSou 独立网盘聚合搜索设置
  getPanSouSettings: () => request<PanSouSettings>('/api/settings/pansou'),
  updatePanSouSettings: (patch: Partial<PanSouSettings>) =>
    request<PanSouSettings>('/api/settings/pansou', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  testPanSou: (override?: Partial<PanSouSettings>) =>
    request<{ ok: boolean; message: string; pluginsCount?: number; channelsCount?: number }>(
      '/api/settings/pansou/test',
      {
        method: 'POST',
        body: JSON.stringify(override ?? {}),
      },
    ),

  // 在线字幕搜索
  searchSubtitles: (params: {
    keyword?: string;
    title?: string;
    originalTitle?: string;
    fileName?: string;
    season?: number;
    episode?: number;
    tmdbId?: number;
    mediaType?: TMDBMediaType;
    imdbId?: string;
    provider?: SubtitleProviderId;
    lang?: SubtitleLangFilter;
  }) => {
    const sp = new URLSearchParams();
    if (params.keyword) sp.set('keyword', params.keyword);
    if (params.title) sp.set('title', params.title);
    if (params.originalTitle) sp.set('originalTitle', params.originalTitle);
    if (params.fileName) sp.set('fileName', params.fileName);
    if (params.season) sp.set('season', String(params.season));
    if (params.episode) sp.set('episode', String(params.episode));
    if (params.tmdbId) sp.set('tmdbId', String(params.tmdbId));
    if (params.mediaType) sp.set('mediaType', params.mediaType);
    if (params.imdbId) sp.set('imdbId', params.imdbId);
    if (params.provider) sp.set('provider', params.provider);
    if (params.lang) sp.set('lang', params.lang);
    return request<OnlineSubtitleSearchResponse>(`/api/subtitles/search?${sp.toString()}`);
  },
};

export type SiteSearchTier = 'curated' | 'rest' | 'full';

export type SiteSearchStreamEvent =
  | {
      type: 'start';
      total: number;
      tier?: SiteSearchTier;
      totalEligible?: number;
      remainingCount?: number;
      skippedCooldownCount?: number;
    }
  | {
      type: 'site';
      finished: number;
      total: number;
      siteKey: string;
      siteName: string;
      items: MovieItem[];
      error?: string;
    }
  | {
      type: 'done';
      finished: number;
      total: number;
      tier?: SiteSearchTier;
      totalEligible?: number;
      remainingCount?: number;
      skippedCooldownCount?: number;
    };

export function subscribeSiteSearch(
  keyword: string,
  onEvent: (event: SiteSearchStreamEvent) => void,
  onError?: () => void,
  options?: { onlyJar?: boolean; tier?: SiteSearchTier },
): () => void {
  const params = new URLSearchParams({ keyword });
  if (options?.onlyJar) params.set('onlyJar', '1');
  if (options?.tier) params.set('tier', options.tier);
  const es = new EventSource(`/api/spider/search/stream?${params.toString()}`, {
    withCredentials: true,
  });
  es.onmessage = evt => {
    try {
      const data = JSON.parse(evt.data) as SiteSearchStreamEvent;
      onEvent(data);
      if (data.type === 'done') {
        es.close();
      }
    } catch {
      // ignore parse errors
    }
  };
  es.onerror = () => {
    es.close();
    onError?.();
  };
  return () => {
    es.close();
  };
}

export interface TmdbScanJobSummary {
  workKey: string;
  mediaType: TMDBMediaType;
  tmdbId: number;
  season: number;
  title: string;
  keyword: string;
  extraKeywords?: string[];
  mode: 'full' | 'jar' | 'deep' | 'supplement';
  tier?: SiteSearchTier;
  state: 'starting' | 'searching' | 'done' | 'error' | 'cancelled';
  finished: number;
  total: number;
  totalEligible?: number;
  remainingCount?: number;
  skippedCooldownCount?: number;
  startedAt: number;
  finishedAt: number | null;
  error?: string;
  itemCount: number;
}

export type TmdbScanJobStreamEvent =
  | { type: 'none'; workKey: string }
  | { type: 'snapshot'; job: TmdbScanJobSummary; items: MovieItem[] }
  | { type: 'state'; job: TmdbScanJobSummary }
  | {
      type: 'site';
      job: TmdbScanJobSummary;
      siteKey: string;
      siteName: string;
      items: MovieItem[];
      error?: string;
    }
  | { type: 'done'; job: TmdbScanJobSummary }
  | { type: 'error'; job: TmdbScanJobSummary; error: string }
  | { type: 'cancelled'; job: TmdbScanJobSummary };

export function subscribeTmdbScanJob(
  workKey: string,
  onEvent: (event: TmdbScanJobStreamEvent) => void,
  onError?: () => void,
): () => void {
  const params = new URLSearchParams({ workKey });
  const es = new EventSource(`/api/tmdb/scan/stream?${params.toString()}`, {
    withCredentials: true,
  });
  es.onmessage = evt => {
    try {
      const data = JSON.parse(evt.data) as TmdbScanJobStreamEvent;
      onEvent(data);
      if (
        data.type === 'none' ||
        data.type === 'done' ||
        data.type === 'error' ||
        data.type === 'cancelled' ||
        (data.type === 'snapshot' &&
          data.job.state !== 'starting' &&
          data.job.state !== 'searching')
      ) {
        es.close();
      }
    } catch {
      // ignore parse errors
    }
  };
  es.onerror = () => {
    es.close();
    onError?.();
  };
  return () => {
    es.close();
  };
}

export type SiteProbeStreamEvent =
  | { type: 'snapshot'; job: SiteProbeJobSummary }
  | { type: 'start'; job: SiteProbeJobSummary; total: number }
  | {
      type: 'site';
      job: SiteProbeJobSummary;
      finished: number;
      total: number;
      key: string;
      name: string;
      ok: boolean;
      latencyMs: number;
      count: number;
      searchOk: boolean | null;
      searchCount: number;
      searchLatencyMs: number | null;
      error?: string;
      record: SiteHealthRecord;
    }
  | { type: 'done'; job: SiteProbeJobSummary; finished: number; total: number }
  | { type: 'cancelled'; job: SiteProbeJobSummary; finished: number; total: number }
  | { type: 'error'; job: SiteProbeJobSummary; error: string };

export function subscribeSiteProbe(
  onEvent: (event: SiteProbeStreamEvent) => void,
  onError?: () => void,
): () => void {
  const es = new EventSource('/api/sites/probe/stream', { withCredentials: true });
  es.onmessage = evt => {
    try {
      const data = JSON.parse(evt.data) as SiteProbeStreamEvent;
      onEvent(data);
      if (
        data.type === 'done' ||
        data.type === 'cancelled' ||
        data.type === 'error' ||
        (data.type === 'snapshot' && data.job.state !== 'running')
      ) {
        es.close();
      }
    } catch {
      // ignore
    }
  };
  es.onerror = () => {
    es.close();
    onError?.();
  };
  return () => {
    es.close();
  };
}
