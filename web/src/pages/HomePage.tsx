import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronRight,
  Clapperboard,
  Clock,
  Compass,
  Dices,
  EyeOff,
  Film,
  Flame,
  Loader2,
  Play,
  RefreshCw,
  Settings2,
  SlidersHorizontal,
  Star,
  X,
} from 'lucide-react';
import { api, proxyImageUrl, tmdbImageUrl } from '../lib/api';
import {
  cancelHoverIntent,
  getCachedDoubanMatch,
  prefetchPlayFromHistory,
  prefetchSpiderDetail,
  prefetchTmdbDetail,
  resolveDoubanMatchCached,
  scheduleHoverIntent,
} from '../lib/routePrefetch';
import { readSwrCache, wrapSwrQuery } from '../lib/swrCache';
import {
  countDoubanActiveFilters,
  countTmdbActiveFilters,
  doubanFilterToApiParams,
  doubanFilterToUrlPatch,
  parseDoubanFilterFromUrl,
  parseTmdbFilterFromUrl,
  tmdbFilterToApiParams,
  tmdbFilterToUrlPatch,
  type DoubanFilterState,
  type TMDBFilterState,
} from '../lib/discoverFilters';
import { formatDuration } from '../lib/player';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import {
  buildWatchStatusIndex,
  lookupWatchFavorite,
  WATCH_STATUS_META,
} from '../lib/watchStatus';
import { DiscoverFilterPanel } from '../components/DiscoverFilterPanel';
import { MovieCard } from '../components/MovieCard';
import { PosterSkeletonGrid } from '../components/PosterSkeletonGrid';
import { RandomPickCard, type RandomPickTarget } from '../components/RandomPickCard';
import { SlidingTabs } from '../components/SlidingTabs';
import {
  getActivePosterTransitionKey,
  navigateWithPosterTransition,
} from '../lib/viewTransition';
import type {
  ConfigSummary,
  FavoriteItem,
  MovieItem,
  ShortsListResponse,
  ShortsOverviewResponse,
  TMDBDiscoverCategory,
  TMDBSearchItem,
  WatchHistoryItem,
  WatchStatus,
} from '../lib/types';

const TMDB_DISCOVER_TABS: Array<{ id: TMDBDiscoverCategory; label: string }> = [
  { id: 'trending', label: '本周趋势' },
  { id: 'movie_popular', label: '热门电影' },
  { id: 'tv_popular', label: '热门剧集' },
  { id: 'movie_top', label: '高分电影' },
  { id: 'tv_top', label: '高分剧集' },
];

function buildPlayUrl(item: WatchHistoryItem): string {
  const params = new URLSearchParams({
    source: String(item.sourceIndex),
    ep: String(item.episodeIndex),
  });
  if (item.playFlag) params.set('flag', item.playFlag);
  if (item.tmdbType && item.tmdbId) {
    params.set('tmdbType', item.tmdbType);
    params.set('tmdbId', String(item.tmdbId));
    if (item.tmdbSeason) params.set('season', String(item.tmdbSeason));
  }
  return `/play/${encodeURIComponent(item.siteKey)}/${encodeURIComponent(item.vodId)}?${params.toString()}`;
}

export function HomePage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const cachedConfig = readSwrCache<ConfigSummary>('config:summary');
  const { data: config, isLoading: configLoading } = useQuery({
    queryKey: ['config', 'summary'],
    queryFn: wrapSwrQuery('config:summary', api.getConfigSummary),
    staleTime: 30_000,
    initialData: cachedConfig?.data,
    initialDataUpdatedAt: cachedConfig?.savedAt,
  });

  const cachedHistory = readSwrCache<{ items: WatchHistoryItem[] }>('home:history:v2');
  const { data: historyData } = useQuery({
    queryKey: ['history'],
    queryFn: wrapSwrQuery('home:history:v2', api.getHistory),
    staleTime: 15_000,
    initialData: cachedHistory?.data,
    initialDataUpdatedAt: cachedHistory?.savedAt,
  });

  const cachedFavorites = readSwrCache<{
    items: FavoriteItem[];
    counts: Record<WatchStatus, number>;
  }>('home:favorites');
  const { data: favoritesData } = useQuery({
    queryKey: ['favorites'],
    queryFn: wrapSwrQuery('home:favorites', () => api.getFavorites()),
    staleTime: 30_000,
    initialData: cachedFavorites?.data,
    initialDataUpdatedAt: cachedFavorites?.savedAt,
  });

  const watchStatusIndex = useMemo(
    () => buildWatchStatusIndex(favoritesData?.items ?? []),
    [favoritesData?.items],
  );
  const watchedCount = useMemo(
    () =>
      favoritesData?.counts?.watched ??
      (favoritesData?.items ?? []).filter(i => i.status === 'watched').length,
    [favoritesData],
  );

  const hideWatched = searchParams.get('hw') === '1';

  const continueWatching = useMemo(() => {
    const items = historyData?.items ?? [];
    return items.slice(0, 12);
  }, [historyData?.items]);

  // 浏览状态全部同步在 URL query 中，支持 TMDB 发现（默认）、豆瓣热门与短剧频道
  const viewParam = searchParams.get('view');
  const activeView: 'tmdb' | 'douban' | 'shorts' =
    viewParam === 'douban' ? 'douban' : viewParam === 'shorts' ? 'shorts' : 'tmdb';

  const isTmdbView = activeView === 'tmdb';
  const isDoubanView = activeView === 'douban';
  const isShortsView = activeView === 'shorts';

  useDocumentTitle(isTmdbView ? 'TMDB 发现' : isDoubanView ? '豆瓣热门' : '短剧频道');

  const tmdbCatParam = searchParams.get('tcat');
  const tmdbTab: TMDBDiscoverCategory | 'filter' =
    tmdbCatParam === 'filter'
      ? 'filter'
      : TMDB_DISCOVER_TABS.some(t => t.id === tmdbCatParam)
        ? (tmdbCatParam as TMDBDiscoverCategory)
        : 'trending';
  const isTmdbFilter = isTmdbView && tmdbTab === 'filter';
  const tmdbFilter = useMemo<TMDBFilterState>(
    () => parseTmdbFilterFromUrl(searchParams),
    [searchParams],
  );
  const tmdbFilterCount = useMemo(() => countTmdbActiveFilters(tmdbFilter), [tmdbFilter]);

  const doubanCat = searchParams.get('dcat') || 'hot';
  const isDoubanFilter = isDoubanView && doubanCat === 'filter';
  const doubanFilter = useMemo<DoubanFilterState>(
    () => parseDoubanFilterFromUrl(searchParams),
    [searchParams],
  );
  const doubanFilterCount = useMemo(() => countDoubanActiveFilters(doubanFilter), [doubanFilter]);

  const shortCat = searchParams.get('scat') || 'all';
  const isShortsOverviewMode = isShortsView && shortCat === 'all';

  const page = Math.max(1, Number.parseInt(searchParams.get('page') || '1', 10) || 1);
  const [resolvingDoubanTitle, setResolvingDoubanTitle] = useState<string | null>(null);
  // #2 继续观看横排悬停 700ms 聚光展开
  const [spotHistoryId, setSpotHistoryId] = useState<string | null>(null);
  const spotTimerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (spotTimerRef.current !== null) window.clearTimeout(spotTimerRef.current);
    },
    [],
  );
  const activePosterVtKey = getActivePosterTransitionKey();

  const updateUrlParams = (patch: Record<string, string | null>, replace = false) => {
    const next = new URLSearchParams(searchParams);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === '') next.delete(k);
      else next.set(k, v);
    }
    setSearchParams(next, { replace });
  };

  const toggleHideWatched = () => {
    updateUrlParams({ hw: hideWatched ? null : '1' }, true);
  };

  const tmdbSwrKey = page === 1 && !isTmdbFilter ? `tmdb:discover:${tmdbTab}:1` : null;
  const cachedTmdbDiscover = tmdbSwrKey
    ? readSwrCache<{
        items: TMDBSearchItem[];
        page: number;
        totalPages: number;
        totalResults: number;
      }>(tmdbSwrKey)
    : undefined;

  const {
    data: tmdbDiscover,
    isLoading: tmdbLoading,
    error: tmdbError,
    refetch: refetchTmdbDiscover,
  } = useQuery({
    queryKey: ['tmdb', 'discover', tmdbTab, page],
    queryFn: tmdbSwrKey
      ? wrapSwrQuery(tmdbSwrKey, () => api.discoverTmdb(tmdbTab as TMDBDiscoverCategory, page))
      : () => api.discoverTmdb(tmdbTab as TMDBDiscoverCategory, page),
    enabled: isTmdbView && !isTmdbFilter,
    staleTime: 10 * 60_000,
    initialData: cachedTmdbDiscover?.data,
    initialDataUpdatedAt: cachedTmdbDiscover?.savedAt,
  });

  const {
    data: tmdbFiltered,
    isLoading: tmdbFilterLoading,
    error: tmdbFilterError,
    refetch: refetchTmdbFilter,
  } = useQuery({
    queryKey: ['tmdb', 'filter', tmdbFilter, page],
    queryFn: () => api.filterTmdb(tmdbFilterToApiParams(tmdbFilter, page)),
    enabled: isTmdbFilter,
    staleTime: 10 * 60_000,
  });

  const activeTmdbData = isTmdbFilter ? tmdbFiltered : tmdbDiscover;

  const { data: doubanCats } = useQuery({
    queryKey: ['douban', 'categories'],
    queryFn: api.doubanCategories,
    enabled: isDoubanView,
    staleTime: 30 * 60_000,
  });

  const doubanSwrKey = page === 1 && !isDoubanFilter ? `douban:list:${doubanCat}:1` : null;
  const cachedDoubanData = doubanSwrKey
    ? readSwrCache<{ items: MovieItem[] }>(doubanSwrKey)
    : undefined;

  const {
    data: doubanData,
    isLoading: doubanLoading,
    error: doubanError,
    refetch: refetchDouban,
  } = useQuery({
    queryKey: ['douban', 'list', doubanCat, page],
    queryFn: doubanSwrKey
      ? wrapSwrQuery(doubanSwrKey, () => api.doubanList(doubanCat, page))
      : () => api.doubanList(doubanCat, page),
    enabled: isDoubanView && !isDoubanFilter,
    staleTime: 10 * 60_000,
    initialData: cachedDoubanData?.data,
    initialDataUpdatedAt: cachedDoubanData?.savedAt,
  });

  const {
    data: doubanFiltered,
    isLoading: doubanFilterLoading,
    error: doubanFilterError,
    refetch: refetchDoubanFilter,
  } = useQuery({
    queryKey: ['douban', 'filter', doubanFilter, page],
    queryFn: () => api.filterDouban(doubanFilterToApiParams(doubanFilter, page)),
    enabled: isDoubanFilter,
    staleTime: 10 * 60_000,
  });

  const cachedShortsOverview = readSwrCache<ShortsOverviewResponse>('shorts:overview');
  const {
    data: shortsOverview,
    isLoading: shortsOverviewLoading,
    error: shortsOverviewError,
    refetch: refetchShortsOverview,
  } = useQuery({
    queryKey: ['shorts', 'overview'],
    queryFn: wrapSwrQuery('shorts:overview', () => api.getShortsOverview(false)),
    enabled: isShortsView,
    staleTime: 10 * 60_000,
    initialData: cachedShortsOverview?.data,
    initialDataUpdatedAt: cachedShortsOverview?.savedAt,
  });

  const activeShortTab = useMemo(() => {
    if (!isShortsView || shortCat === 'all') return null;
    return shortsOverview?.tabs.find(t => t.id === shortCat) ?? null;
  }, [isShortsView, shortCat, shortsOverview?.tabs]);

  const shortsListSwrKey =
    activeShortTab && page === 1 ? `shorts:list:${activeShortTab.id}:1` : null;
  const cachedShortsList = shortsListSwrKey
    ? readSwrCache<ShortsListResponse>(shortsListSwrKey)
    : undefined;

  const {
    data: shortsListData,
    isLoading: shortsListLoading,
    error: shortsListError,
    refetch: refetchShortsList,
  } = useQuery({
    queryKey: ['shorts', 'list', activeShortTab?.siteKey, activeShortTab?.typeId, page],
    queryFn: shortsListSwrKey
      ? wrapSwrQuery(shortsListSwrKey, () =>
          api.getShortsList(activeShortTab!.siteKey, activeShortTab!.typeId, page),
        )
      : () => api.getShortsList(activeShortTab!.siteKey, activeShortTab!.typeId, page),
    enabled: Boolean(isShortsView && activeShortTab),
    staleTime: 10 * 60_000,
    initialData: cachedShortsList?.data,
    initialDataUpdatedAt: cachedShortsList?.savedAt,
  });

  const openShortDrama = (item: MovieItem) => {
    const siteKey = item.sourceKey;
    if (!siteKey || !item.vod_id) {
      navigate(`/search?q=${encodeURIComponent(item.vod_name)}`);
      return;
    }
    navigate(
      `/detail/${encodeURIComponent(siteKey)}/${encodeURIComponent(item.vod_id)}?direct=1&kind=short`,
      {
        state: {
          siteName: item.sourceName || siteKey,
          shortDrama: true,
          previewItem: item,
        },
      },
    );
  };

  const inferDoubanIsTv = (item: MovieItem): boolean =>
    (isDoubanFilter && /剧|综艺|动漫|番/i.test(doubanFilter.form)) ||
    (!isDoubanFilter && /tv|show|anime|drama/i.test(doubanCat)) ||
    Boolean(item.vod_remarks && /更新至|全\d+[集期]|第\d+[集期季]/.test(item.vod_remarks));

  const openDoubanItem = async (item: MovieItem) => {
    if (resolvingDoubanTitle) return;
    const inferredTv = inferDoubanIsTv(item);
    const cachedHit = getCachedDoubanMatch(item.vod_name, item.vod_year, inferredTv);
    if (cachedHit) {
      const seasonQuery =
        cachedHit.mediaType === 'tv' && cachedHit.season ? `?season=${cachedHit.season}` : '';
      navigate(`/tmdb/${cachedHit.mediaType}/${cachedHit.tmdbID}${seasonQuery}`);
      return;
    }

    setResolvingDoubanTitle(item.vod_name);
    try {
      const mapped = await resolveDoubanMatchCached(
        { vodName: item.vod_name, year: item.vod_year, inferredTv },
        queryClient,
      );
      if (mapped) {
        const seasonQuery =
          mapped.mediaType === 'tv' && mapped.season ? `?season=${mapped.season}` : '';
        navigate(`/tmdb/${mapped.mediaType}/${mapped.tmdbID}${seasonQuery}`);
        return;
      }
    } catch {
      // ignore and fallback to search
    } finally {
      setResolvingDoubanTitle(null);
    }
    navigate(`/search?q=${encodeURIComponent(item.vod_name)}`);
  };

  // 「随便挑一部」随机抽签状态（切换视角或筛选条件自动重置）
  const [randomPick, setRandomPick] = useState<RandomPickTarget | null>(null);
  const [pickingRandom, setPickingRandom] = useState(false);
  const [randomTip, setRandomTip] = useState<string | null>(null);
  const seenPickKeysRef = useRef<Set<string>>(new Set());

  const randomContextKey = useMemo(() => {
    const hwKey = hideWatched ? ':hw1' : ':hw0';
    if (isTmdbView) {
      return (isTmdbFilter ? `tmdb:filter:${JSON.stringify(tmdbFilter)}` : `tmdb:${tmdbTab}`) + hwKey;
    }
    if (isShortsView) {
      return `shorts:${shortCat}` + hwKey;
    }
    return (isDoubanFilter ? `douban:filter:${JSON.stringify(doubanFilter)}` : `douban:${doubanCat}`) + hwKey;
  }, [
    isTmdbView,
    isTmdbFilter,
    tmdbFilter,
    tmdbTab,
    isShortsView,
    shortCat,
    isDoubanFilter,
    doubanFilter,
    doubanCat,
    hideWatched,
  ]);

  useEffect(() => {
    setRandomPick(null);
    setRandomTip(null);
    seenPickKeysRef.current.clear();
  }, [randomContextKey]);

  const isTmdbItemWatched = (item: TMDBSearchItem): boolean =>
    lookupWatchFavorite(watchStatusIndex, {
      tmdbType: item.mediaType,
      tmdbId: item.tmdbID,
      title: item.title,
    })?.status === 'watched';

  const isMovieItemWatched = (item: MovieItem, siteKey?: string): boolean =>
    lookupWatchFavorite(watchStatusIndex, {
      siteKey: siteKey || item.sourceKey,
      vodId: item.vod_id,
      title: item.vod_name,
    })?.status === 'watched';

  const handlePickRandom = async () => {
    if (pickingRandom) return;
    setPickingRandom(true);
    setRandomTip(null);

    try {
      if (isTmdbView) {
        const filterPool = (items: TMDBSearchItem[]) =>
          hideWatched ? items.filter(it => !isTmdbItemWatched(it)) : items;
        const currentItems = activeTmdbData?.items ?? [];
        const maxSamplePages = Math.max(1, Math.min(8, activeTmdbData?.totalPages ?? 1));
        const shouldExploreOtherPage =
          maxSamplePages > 1 &&
          (seenPickKeysRef.current.size >= 2 || filterPool(currentItems).length === 0);

        let pool: TMDBSearchItem[] = filterPool(currentItems);
        if (shouldExploreOtherPage) {
          const attempts = Math.min(3, maxSamplePages);
          for (let attempt = 0; attempt < attempts; attempt += 1) {
            const randomPage = Math.floor(Math.random() * maxSamplePages) + 1;
            const fetched = isTmdbFilter
              ? await queryClient.fetchQuery({
                  queryKey: ['tmdb', 'filter', tmdbFilter, randomPage],
                  queryFn: () => api.filterTmdb(tmdbFilterToApiParams(tmdbFilter, randomPage)),
                  staleTime: 10 * 60_000,
                })
              : await queryClient.fetchQuery({
                  queryKey: ['tmdb', 'discover', tmdbTab, randomPage],
                  queryFn: () => api.discoverTmdb(tmdbTab as TMDBDiscoverCategory, randomPage),
                  staleTime: 10 * 60_000,
                });
            const filtered = filterPool(fetched.items);
            if (filtered.length > 0) {
              pool = filtered;
              break;
            }
          }
        } else if (pool.length === 0 && currentItems.length === 0) {
          const fetched = isTmdbFilter
            ? await queryClient.fetchQuery({
                queryKey: ['tmdb', 'filter', tmdbFilter, 1],
                queryFn: () => api.filterTmdb(tmdbFilterToApiParams(tmdbFilter, 1)),
                staleTime: 10 * 60_000,
              })
            : await queryClient.fetchQuery({
                queryKey: ['tmdb', 'discover', tmdbTab, 1],
                queryFn: () => api.discoverTmdb(tmdbTab as TMDBDiscoverCategory, 1),
                staleTime: 10 * 60_000,
              });
          pool = filterPool(fetched.items);
        }

        if (pool.length === 0) {
          setRandomTip(
            hideWatched
              ? '当前条件下抽样到的作品都已标记为「已看」，试试放宽条件或关闭「隐藏已看」。'
              : '当前筛选条件下暂无可推荐作品，试试放宽评分或减少题材条件。',
          );
          return;
        }

        let unseen = pool.filter(
          item => !seenPickKeysRef.current.has(`${item.mediaType}:${item.tmdbID}`),
        );
        if (unseen.length === 0) {
          seenPickKeysRef.current.clear();
          unseen = pool;
        }
        const chosen = unseen[Math.floor(Math.random() * unseen.length)];
        seenPickKeysRef.current.add(`${chosen.mediaType}:${chosen.tmdbID}`);
        setRandomPick({ source: 'tmdb', item: chosen });
        return;
      }

      if (isDoubanView) {
        const filterPool = (items: MovieItem[]) =>
          hideWatched ? items.filter(it => !isMovieItemWatched(it)) : items;
        // 豆瓣接口频率较敏感：优先从已加载列表抽签，抽完本页再请求下一页
        let rawPool = isDoubanFilter ? doubanFiltered?.items ?? [] : doubanData?.items ?? [];
        if (rawPool.length === 0) {
          if (isDoubanFilter) {
            const fetched = await queryClient.fetchQuery({
              queryKey: ['douban', 'filter', doubanFilter, page],
              queryFn: () => api.filterDouban(doubanFilterToApiParams(doubanFilter, page)),
              staleTime: 10 * 60_000,
            });
            rawPool = fetched.items;
          } else {
            const fetched = await queryClient.fetchQuery({
              queryKey: ['douban', 'list', doubanCat, page],
              queryFn: () => api.doubanList(doubanCat, page),
              staleTime: 10 * 60_000,
            });
            rawPool = fetched.items;
          }
        }

        let pool = filterPool(rawPool);
        let unseen = pool.filter(item => !seenPickKeysRef.current.has(item.vod_id || item.vod_name));
        if (unseen.length === 0) {
          const canFetchNext = isDoubanFilter ? Boolean(doubanFiltered?.hasMore) && page < 5 : page < 5;
          if (canFetchNext) {
            const nextPage = page + 1;
            const fetched = isDoubanFilter
              ? await queryClient.fetchQuery({
                  queryKey: ['douban', 'filter', doubanFilter, nextPage],
                  queryFn: () => api.filterDouban(doubanFilterToApiParams(doubanFilter, nextPage)),
                  staleTime: 10 * 60_000,
                })
              : await queryClient.fetchQuery({
                  queryKey: ['douban', 'list', doubanCat, nextPage],
                  queryFn: () => api.doubanList(doubanCat, nextPage),
                  staleTime: 10 * 60_000,
                });
            const nextFiltered = filterPool(fetched.items);
            if (nextFiltered.length > 0) {
              pool = nextFiltered;
              unseen = nextFiltered.filter(
                item => !seenPickKeysRef.current.has(item.vod_id || item.vod_name),
              );
            }
          }
          if (unseen.length === 0 && pool.length > 0) {
            seenPickKeysRef.current.clear();
            unseen = pool;
          }
        }

        if (unseen.length === 0) {
          setRandomTip(
            hideWatched
              ? '当前列表中的作品都已标记为「已看」，试试翻页、放宽条件或关闭「隐藏已看」。'
              : '当前筛选条件下暂无可推荐作品，试试放宽评分或减少标签条件。',
          );
          return;
        }

        const chosen = unseen[Math.floor(Math.random() * unseen.length)];
        seenPickKeysRef.current.add(chosen.vod_id || chosen.vod_name);
        setRandomPick({ source: 'douban', item: chosen });
        return;
      }

      if (isShortsView) {
        const rawPool = isShortsOverviewMode
          ? (shortsOverview?.sections ?? []).flatMap(s => s.items)
          : shortsListData?.items ?? [];
        const pool = hideWatched ? rawPool.filter(it => !isMovieItemWatched(it)) : rawPool;
        if (pool.length === 0) {
          setRandomTip(
            hideWatched
              ? '当前短剧列表都已标记为「已看」，试试切换题材或关闭「隐藏已看」。'
              : '暂无可挑选的短剧，请先等待短剧榜单加载完成。',
          );
          return;
        }
        let unseen = pool.filter(
          item => !seenPickKeysRef.current.has(`${item.sourceKey || ''}:${item.vod_id}`),
        );
        if (unseen.length === 0) {
          seenPickKeysRef.current.clear();
          unseen = pool;
        }
        const chosen = unseen[Math.floor(Math.random() * unseen.length)];
        seenPickKeysRef.current.add(`${chosen.sourceKey || ''}:${chosen.vod_id}`);
        setRandomPick({ source: 'short', item: chosen });
      }
    } catch (err) {
      setRandomTip(err instanceof Error ? err.message : '随机挑选失败，请稍后重试');
    } finally {
      setPickingRandom(false);
    }
  };

  const handleSelectView = (target: 'tmdb' | 'douban' | 'shorts') => {
    const next = new URLSearchParams();
    if (target !== 'tmdb') {
      next.set('view', target);
    }
    setSearchParams(next);
  };

  const handleRemoveHistory = async (id: string) => {
    await api.deleteHistory(id);
    await queryClient.invalidateQueries({ queryKey: ['history'] });
  };

  const rawVideos = isDoubanView
    ? isDoubanFilter
      ? doubanFiltered?.items ?? []
      : doubanData?.items ?? []
    : [];

  const rawTmdbItems = activeTmdbData?.items ?? [];
  const displayedTmdbItems = hideWatched
    ? rawTmdbItems.filter(it => !isTmdbItemWatched(it))
    : rawTmdbItems;
  const hiddenTmdbCount = rawTmdbItems.length - displayedTmdbItems.length;

  const videos =
    hideWatched && isDoubanView
      ? rawVideos.filter(it => !isMovieItemWatched(it))
      : rawVideos;
  const hiddenVideoCount = rawVideos.length - videos.length;

  const rawShortItems = shortsListData?.items ?? [];
  const displayedShortItems =
    hideWatched && isShortsView && !isShortsOverviewMode
      ? rawShortItems.filter(it => !isMovieItemWatched(it))
      : rawShortItems;
  const hiddenShortCount = rawShortItems.length - displayedShortItems.length;

  // 首屏榜单绝不被站点配置阻塞：直接按当前发现榜单状态决定加载态
  const isLoading = isTmdbView
    ? isTmdbFilter
      ? tmdbFilterLoading
      : tmdbLoading
    : isShortsView
      ? isShortsOverviewMode || !activeShortTab
        ? shortsOverviewLoading
        : shortsListLoading
      : isDoubanFilter
        ? doubanFilterLoading
        : doubanLoading;

  const activeError = isTmdbView
    ? isTmdbFilter
      ? tmdbFilterError
      : tmdbError
    : isShortsView
      ? isShortsOverviewMode || !activeShortTab
        ? shortsOverviewError
        : shortsListError
      : isDoubanFilter
        ? doubanFilterError
        : doubanError;

  return (
    <div className="mx-auto max-w-[1440px] px-4 pb-10 pt-4 sm:px-6 sm:pb-16 sm:pt-6">
      {/* 未配置提示条 */}
      {!configLoading && config && (!config.apiUrl || config.enabledSiteCount === 0) && (
        <div className="mb-6 flex flex-col gap-3 rounded-2xl border border-amber-400/20 bg-amber-400/[0.06] p-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
          <div className="flex items-start gap-3">
            <Settings2 className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" strokeWidth={1.75} />
            <div>
              <p className="text-sm font-medium text-amber-100">尚未导入 TVBox 视频源</p>
              <p className="mt-0.5 text-xs leading-relaxed text-zinc-400">
                当前正在浏览推荐榜单。导入 CatNode 配置包或 JSON 配置源后即可搜索并直接观看。
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => navigate('/settings')}
            className="inline-flex h-10 w-full shrink-0 items-center justify-center gap-1.5 rounded-lg bg-amber-400 px-4 text-xs font-medium text-zinc-950 transition-colors hover:bg-amber-300 active:scale-[0.98] sm:h-9 sm:w-auto"
          >
            <Settings2 className="h-3.5 w-3.5" strokeWidth={1.75} />
            去配置视频源
          </button>
        </div>
      )}

      {/* 继续观看横栏 */}
      {continueWatching.length > 0 && (
        <section className="mb-6">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-amber-400" strokeWidth={1.75} />
              <h2 className="text-sm font-medium text-white">继续观看</h2>
            </div>
            <Link
              to="/history"
              className="inline-flex items-center gap-0.5 py-1 text-xs text-zinc-400 transition-colors hover:text-amber-300"
            >
              全部记录
              <ChevronRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          <div className="no-scrollbar flex snap-x snap-mandatory gap-3 overflow-x-auto pb-1">
            {continueWatching.map(item => {
              const isFinished =
                item.duration > 0 && (item.progress <= 0 || item.progress >= item.duration * 0.95);
              const pct = isFinished
                ? 100
                : item.duration > 0
                  ? Math.min(100, Math.round((item.progress / item.duration) * 100))
                  : 0;
              const img = proxyImageUrl(item.vodPic);
              const isSpot = spotHistoryId === item.id;
              return (
                <div
                  key={item.id}
                  onMouseEnter={e => {
                    scheduleHoverIntent(e.currentTarget, () =>
                      prefetchPlayFromHistory(queryClient, item),
                    );
                    if (spotTimerRef.current !== null) window.clearTimeout(spotTimerRef.current);
                    spotTimerRef.current = window.setTimeout(() => {
                      setSpotHistoryId(item.id);
                    }, 700);
                  }}
                  onMouseLeave={e => {
                    cancelHoverIntent(e.currentTarget);
                    if (spotTimerRef.current !== null) {
                      window.clearTimeout(spotTimerRef.current);
                      spotTimerRef.current = null;
                    }
                    setSpotHistoryId(cur => (cur === item.id ? null : cur));
                  }}
                  onPointerDown={() => prefetchPlayFromHistory(queryClient, item)}
                  style={{
                    transition:
                      'width 260ms cubic-bezier(0.2, 0, 0, 1), border-color 200ms cubic-bezier(0.2, 0, 0, 1), box-shadow 260ms cubic-bezier(0.2, 0, 0, 1)',
                  }}
                  className={`group relative flex shrink-0 snap-start gap-3 overflow-hidden rounded-xl border bg-[#12141a] p-2.5 ${
                    isSpot
                      ? 'w-64 border-amber-400/60 shadow-[0_14px_32px_rgba(0,0,0,0.65),0_0_20px_rgba(251,191,36,0.12)] sm:w-[348px]'
                      : 'w-60 border-white/8 hover:border-amber-400/35 sm:w-64'
                  }`}
                >
                  {isSpot && img && (
                    <img
                      src={img}
                      alt=""
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 hidden h-full w-full scale-110 object-cover opacity-20 blur-xl transition-opacity duration-300 sm:block"
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => navigate(buildPlayUrl(item))}
                    className={`relative z-10 shrink-0 overflow-hidden rounded-lg bg-[#181b22] transition-all duration-200 ${
                      isSpot ? 'h-20 w-14 sm:w-20' : 'h-20 w-14'
                    }`}
                  >
                    {img ? (
                      <img
                        src={img}
                        alt={item.vodName}
                        loading="lazy"
                        decoding="async"
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-zinc-600">
                        <Film className="h-5 w-5" strokeWidth={1.5} />
                      </div>
                    )}
                    <div className="absolute inset-0 flex items-center justify-center bg-black/35 opacity-85 transition-opacity sm:opacity-0 sm:group-hover:opacity-100">
                      <Play className="h-5 w-5 fill-white text-white" />
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => navigate(buildPlayUrl(item))}
                    className="relative z-10 flex min-w-0 flex-1 flex-col justify-between py-0.5 text-left"
                  >
                    <div className="pr-7">
                      <p className="truncate text-xs font-medium text-white group-hover:text-amber-300">
                        {item.vodName}
                      </p>
                      <p className="mt-0.5 truncate text-[11px] text-zinc-400">
                        {item.episodeTitle || item.episodeName || `第 ${item.episodeIndex + 1} 集`}
                        {isSpot && item.siteName ? ` · ${item.siteName}` : ''}
                      </p>
                    </div>
                    <div>
                      <div className="mb-1 flex items-center justify-between gap-2 text-[11px] text-zinc-500 tabular-nums">
                        <span className="truncate">
                          {isFinished
                            ? '已看完'
                            : item.progress > 0
                              ? formatDuration(item.progress)
                              : '刚开始'}
                        </span>
                        {isSpot ? (
                          <span className="cb-pill-in hidden items-center gap-1 rounded bg-amber-400 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-950 sm:inline-flex">
                            <Play className="h-2.5 w-2.5 fill-current" />
                            继续播
                          </span>
                        ) : (
                          pct > 0 && <span className="text-amber-300">{pct}%</span>
                        )}
                      </div>
                      <div className="h-1 w-full overflow-hidden rounded-full bg-white/10">
                        <div className="h-full rounded-full bg-amber-400" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={e => {
                      e.stopPropagation();
                      void handleRemoveHistory(item.id);
                    }}
                    title="从继续观看移除"
                    aria-label="从继续观看移除"
                    className="absolute right-1.5 top-1.5 z-10 inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-500 opacity-75 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 hover:bg-white/10 hover:text-rose-300"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 发现视角切换栏（#6 丝滑跟随胶囊滑块） */}
      <section className="mb-4 flex flex-wrap items-center justify-between gap-2 sm:mb-5">
        <SlidingTabs<'tmdb' | 'douban' | 'shorts'>
          variant="amber"
          value={activeView}
          onChange={handleSelectView}
          items={[
            {
              value: 'tmdb',
              label: (
                <>
                  <Flame className="h-3.5 w-3.5" strokeWidth={1.9} />
                  <span>TMDB 发现</span>
                </>
              ),
            },
            {
              value: 'douban',
              label: (
                <>
                  <Compass className="h-3.5 w-3.5" strokeWidth={1.9} />
                  <span>豆瓣热门</span>
                </>
              ),
            },
            {
              value: 'shorts',
              label: (
                <>
                  <Clapperboard className="h-3.5 w-3.5" strokeWidth={1.9} />
                  <span>短剧</span>
                </>
              ),
            },
          ]}
        />

        {(config?.enabledSiteCount ?? 0) > 0 && (
          <Link
            to="/settings"
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-white/8 bg-[#12141a] px-2.5 text-xs text-zinc-400 transition-colors hover:border-amber-400/35 hover:text-zinc-200"
            title="管理后台聚合片源站点"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            <span className="hidden sm:inline">片源引擎已启用</span>
            <strong className="font-medium text-zinc-200 tabular-nums">{(config?.enabledSiteCount ?? 0)} 站</strong>
          </Link>
        )}
      </section>

      {/* 二级分类栏：TMDB 发现 / 短剧题材 / 豆瓣频道（#6 跟随滑块） */}
      {isTmdbView ? (
        <div className="mb-5">
          <div className="mb-4 flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <SlidingTabs<TMDBDiscoverCategory | 'filter'>
              variant="glass"
              value={tmdbTab}
              onChange={next => updateUrlParams({ view: 'tmdb', tcat: next, page: null })}
              items={[
                ...TMDB_DISCOVER_TABS.map(tab => ({ value: tab.id, label: tab.label })),
                {
                  value: 'filter',
                  label: (
                    <>
                      <SlidersHorizontal className="h-3.5 w-3.5" strokeWidth={1.75} />
                      <span>筛选找片</span>
                      {tmdbFilterCount > 0 && (
                        <span className="rounded bg-amber-400 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-zinc-950 tabular-nums">
                          {tmdbFilterCount}
                        </span>
                      )}
                    </>
                  ),
                },
              ]}
            />

            {!isTmdbFilter && (
              <div className="flex items-center gap-2">
                {(watchedCount > 0 || hideWatched) && (
                  <button
                    type="button"
                    onClick={toggleHideWatched}
                    title="隐藏已标记为「已看」的影片（随机抽签也会跳过）"
                    className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
                      hideWatched
                        ? 'border-white/25 bg-white/14 text-white'
                        : 'border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <EyeOff className="h-3.5 w-3.5" strokeWidth={1.75} />
                    隐藏已看
                  </button>
                )}
                <button
                  type="button"
                  disabled={pickingRandom}
                  onClick={() => void handlePickRandom()}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-400/12 px-3 text-xs font-medium text-amber-300 transition-colors hover:bg-amber-400/20 disabled:opacity-50"
                >
                  <Dices className={`h-3.5 w-3.5 ${pickingRandom ? 'animate-spin' : ''}`} strokeWidth={1.75} />
                  随便挑一部
                </button>
              </div>
            )}
          </div>

          {isTmdbFilter && (
            <DiscoverFilterPanel
              mode="tmdb"
              value={tmdbFilter}
              onChange={next => updateUrlParams(tmdbFilterToUrlPatch(next))}
              totalResults={tmdbFiltered?.totalResults}
              pickingRandom={pickingRandom}
              onPickRandom={() => void handlePickRandom()}
              hideWatched={hideWatched}
              watchedCount={watchedCount}
              onToggleHideWatched={toggleHideWatched}
            />
          )}
        </div>
      ) : isShortsView ? (
        <div className="mb-5">
          <div className="mb-4 flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <SlidingTabs<string>
              variant="glass"
              value={activeShortTab ? activeShortTab.id : 'all'}
              onChange={next =>
                updateUrlParams({
                  view: 'shorts',
                  scat: next === 'all' ? null : next,
                  page: null,
                })
              }
              items={[
                { value: 'all', label: '精选推荐' },
                ...(shortsOverview?.tabs ?? []).map(tab => ({
                  value: tab.id,
                  label: tab.title,
                })),
              ]}
            />

            <div className="flex items-center gap-2">
              {(watchedCount > 0 || hideWatched) && (
                <button
                  type="button"
                  onClick={toggleHideWatched}
                  title="隐藏已标记为「已看」的短剧（随机抽签也会跳过）"
                  className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
                    hideWatched
                      ? 'border-white/25 bg-white/14 text-white'
                      : 'border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  <EyeOff className="h-3.5 w-3.5" strokeWidth={1.75} />
                  隐藏已看
                </button>
              )}
              <button
                type="button"
                disabled={pickingRandom}
                onClick={() => void handlePickRandom()}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-400/12 px-3 text-xs font-medium text-amber-300 transition-colors hover:bg-amber-400/20 disabled:opacity-50"
              >
                <Dices className={`h-3.5 w-3.5 ${pickingRandom ? 'animate-spin' : ''}`} strokeWidth={1.75} />
                随便挑一部
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="mb-5">
          <div className="mb-4 flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <SlidingTabs<string>
              variant="glass"
              value={doubanCat}
              onChange={next => updateUrlParams({ view: 'douban', dcat: next, page: null })}
              items={[
                ...(doubanCats?.categories ?? []).map(cat => ({ value: cat.id, label: cat.name })),
                {
                  value: 'filter',
                  label: (
                    <>
                      <SlidersHorizontal className="h-3.5 w-3.5" strokeWidth={1.75} />
                      <span>筛选找片</span>
                      {doubanFilterCount > 0 && (
                        <span className="rounded bg-amber-400 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-zinc-950 tabular-nums">
                          {doubanFilterCount}
                        </span>
                      )}
                    </>
                  ),
                },
              ]}
            />

            {!isDoubanFilter && (
              <div className="flex items-center gap-2">
                {(watchedCount > 0 || hideWatched) && (
                  <button
                    type="button"
                    onClick={toggleHideWatched}
                    title="隐藏已标记为「已看」的影片（随机抽签也会跳过）"
                    className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
                      hideWatched
                        ? 'border-white/25 bg-white/14 text-white'
                        : 'border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <EyeOff className="h-3.5 w-3.5" strokeWidth={1.75} />
                    隐藏已看
                  </button>
                )}
                <button
                  type="button"
                  disabled={pickingRandom}
                  onClick={() => void handlePickRandom()}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-400/12 px-3 text-xs font-medium text-amber-300 transition-colors hover:bg-amber-400/20 disabled:opacity-50"
                >
                  <Dices className={`h-3.5 w-3.5 ${pickingRandom ? 'animate-spin' : ''}`} strokeWidth={1.75} />
                  随便挑一部
                </button>
              </div>
            )}
          </div>

          {isDoubanFilter && (
            <DiscoverFilterPanel
              mode="douban"
              value={doubanFilter}
              onChange={next => updateUrlParams(doubanFilterToUrlPatch(next))}
              pickingRandom={pickingRandom}
              onPickRandom={() => void handlePickRandom()}
              hideWatched={hideWatched}
              watchedCount={watchedCount}
              onToggleHideWatched={toggleHideWatched}
            />
          )}
        </div>
      )}

      {/* 「随便挑一部」抽签提示或聚焦推荐卡 */}
      {randomTip && (
        <div className="mb-5 flex items-center justify-between gap-3 rounded-xl border border-amber-400/25 bg-amber-400/[0.06] px-4 py-2.5 text-xs text-amber-200">
          <span>{randomTip}</span>
          <button
            type="button"
            onClick={() => setRandomTip(null)}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-amber-300/70 hover:bg-white/10 hover:text-amber-200"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {randomPick && (
        <RandomPickCard
          pick={randomPick}
          loading={pickingRandom || Boolean(resolvingDoubanTitle)}
          onReroll={() => void handlePickRandom()}
          onClose={() => setRandomPick(null)}
          onOpen={() => {
            if (randomPick.source === 'tmdb') {
              navigate(`/tmdb/${randomPick.item.mediaType}/${randomPick.item.tmdbID}`, {
                state: { searchItem: randomPick.item },
              });
            } else if (randomPick.source === 'short') {
              openShortDrama(randomPick.item);
            } else {
              void openDoubanItem(randomPick.item);
            }
          }}
        />
      )}

      {/* 内容网格（#3 1:1 结构扫光骨架屏） */}
      {isLoading ? (
        <PosterSkeletonGrid count={10} />
      ) : activeError ? (
        <div className="flex min-h-[280px] flex-col items-center justify-center gap-3 rounded-2xl border border-white/8 bg-[#12141a] p-6 text-center">
          <p className="text-sm text-rose-300">
            {activeError instanceof Error ? activeError.message : '加载失败'}
          </p>
          <button
            type="button"
            onClick={() => {
              if (isTmdbView) {
                if (isTmdbFilter) void refetchTmdbFilter();
                else void refetchTmdbDiscover();
              } else if (isShortsView) {
                if (isShortsOverviewMode || !activeShortTab) void refetchShortsOverview();
                else void refetchShortsList();
              } else if (isDoubanFilter) {
                void refetchDoubanFilter();
              } else {
                void refetchDouban();
              }
            }}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/12 bg-white/8 px-4 text-xs font-medium text-white hover:bg-white/14"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            重试
          </button>
        </div>
      ) : isTmdbView ? (
        displayedTmdbItems.length === 0 ? (
          <div className="flex min-h-[240px] flex-col items-center justify-center gap-3 rounded-2xl border border-white/8 bg-[#12141a] p-6 text-center text-sm text-zinc-400">
            <p>
              {hiddenTmdbCount > 0
                ? `本页 ${hiddenTmdbCount} 部影片均已标记为「已看」`
                : isTmdbFilter
                  ? '没有符合当前筛选条件的作品，试试减少题材组合或放宽评分/年代'
                  : '暂无 TMDB 推荐内容，请检查设置页中的 TMDB 连接'}
            </p>
            {hiddenTmdbCount > 0 && (
              <button
                type="button"
                onClick={toggleHideWatched}
                className="h-9 rounded-lg border border-white/12 bg-white/8 px-4 text-xs font-medium text-zinc-200 hover:bg-white/14"
              >
                显示已看影片
              </button>
            )}
          </div>
        ) : (
          <>
            {hiddenTmdbCount > 0 && (
              <div className="mb-3 flex items-center justify-between rounded-xl border border-white/10 bg-[#12141a] px-3.5 py-2 text-xs text-zinc-300">
                <span>已隐藏本页 {hiddenTmdbCount} 部已看影片</span>
                <button
                  type="button"
                  onClick={toggleHideWatched}
                  className="text-amber-300 hover:text-amber-200"
                >
                  显示全部
                </button>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4 lg:grid-cols-5 lg:gap-5">
              {displayedTmdbItems.map((item, idx) => {
                const poster = tmdbImageUrl(item.imageBase, item.posterPath, 'w342');
                const fav = lookupWatchFavorite(watchStatusIndex, {
                  tmdbType: item.mediaType,
                  tmdbId: item.tmdbID,
                  title: item.title,
                });
                const eager = idx < 6;
                const posterKey = `${item.mediaType}_${item.tmdbID}`;
                return (
                  <button
                    key={posterKey}
                    type="button"
                    onPointerEnter={e =>
                      scheduleHoverIntent(e.currentTarget, () =>
                        prefetchTmdbDetail(queryClient, item.mediaType, item.tmdbID),
                      )
                    }
                    onPointerLeave={e => cancelHoverIntent(e.currentTarget)}
                    onPointerDown={() =>
                      prefetchTmdbDetail(queryClient, item.mediaType, item.tmdbID)
                    }
                    onClick={e => {
                      const frameEl = e.currentTarget.querySelector<HTMLElement>('[data-poster-frame]');
                      navigateWithPosterTransition(
                        navigate,
                        `/tmdb/${item.mediaType}/${item.tmdbID}`,
                        { state: { searchItem: item } },
                        posterKey,
                        frameEl,
                      );
                    }}
                    className="cb-card group relative flex flex-col text-left focus:outline-none"
                  >
                    <div
                      data-poster-frame="true"
                      style={
                        activePosterVtKey === posterKey
                          ? { viewTransitionName: 'cb-poster' }
                          : undefined
                      }
                      className="cb-card-frame relative aspect-[2/3] w-full overflow-hidden rounded-xl bg-[#16181f] ring-1 ring-white/8 group-hover:ring-amber-400/55"
                    >
                      {poster ? (
                        <img
                          src={poster}
                          alt={item.title}
                          loading={eager ? 'eager' : 'lazy'}
                          decoding="async"
                          fetchPriority={eager ? 'high' : 'auto'}
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-zinc-600">
                          <Film className="h-8 w-8" strokeWidth={1.5} />
                          <span className="max-w-[80%] truncate text-xs">{item.title}</span>
                        </div>
                      )}
                      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/85 via-black/30 to-transparent" />
                      <span
                        aria-hidden="true"
                        className="cb-play-pop pointer-events-none absolute bottom-9 right-2.5 z-20 hidden h-8 w-8 items-center justify-center rounded-full bg-amber-400 text-zinc-950 shadow-lg shadow-black/60 sm:inline-flex"
                      >
                        <Play className="ml-0.5 h-3.5 w-3.5 fill-current" />
                      </span>
                      <span className="absolute left-2 top-2 z-10 rounded bg-black/75 px-1.5 py-0.5 text-[11px] font-medium text-zinc-200 backdrop-blur-sm">
                        {item.mediaType === 'tv' ? '剧集' : '电影'}
                      </span>
                      {fav && (
                        <span
                          className={`absolute right-2 top-2 z-10 rounded px-1.5 py-0.5 text-[11px] font-medium backdrop-blur-sm ${WATCH_STATUS_META[fav.status].badgeClass}`}
                        >
                          {WATCH_STATUS_META[fav.status].shortLabel}
                        </span>
                      )}
                      {item.rating && (
                        <span className="absolute bottom-2 right-2 z-10 inline-flex items-center gap-1 rounded bg-black/75 px-1.5 py-0.5 text-[11px] font-medium text-amber-300 tabular-nums backdrop-blur-sm">
                          <Star className="h-3 w-3 fill-current" />
                          {item.rating.toFixed(1)}
                        </span>
                      )}
                    </div>
                    <h3 className="mt-2 line-clamp-1 text-sm font-medium text-zinc-100 transition-colors group-hover:text-amber-300">
                      {item.title}
                    </h3>
                    {item.year && (
                      <p className="mt-0.5 line-clamp-1 text-xs text-zinc-500 tabular-nums">{item.year}</p>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="mt-8 flex items-center justify-center gap-3">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => {
                  updateUrlParams({ page: page - 1 > 1 ? String(page - 1) : null });
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                className="h-10 rounded-lg border border-white/10 bg-[#12141a] px-4 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35 sm:h-9"
              >
                上一页
              </button>
              <span className="text-xs text-zinc-400 tabular-nums">
                第 {page} 页
                {activeTmdbData?.totalPages && activeTmdbData.totalPages > 1
                  ? ` / ${activeTmdbData.totalPages}`
                  : ''}
              </span>
              <button
                type="button"
                disabled={Boolean(activeTmdbData && page >= activeTmdbData.totalPages)}
                onClick={() => {
                  updateUrlParams({ page: String(page + 1) });
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                className="h-10 rounded-lg border border-white/10 bg-[#12141a] px-4 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35 sm:h-9"
              >
                下一页
              </button>
            </div>
          </>
        )
      ) : isShortsView ? (
        isShortsOverviewMode || !activeShortTab ? (
          (shortsOverview?.sections ?? []).length === 0 ? (
            <div className="flex min-h-[240px] flex-col items-center justify-center gap-3 rounded-2xl border border-white/8 bg-[#12141a] p-6 text-center text-sm text-zinc-400">
              <p>暂未找到可用短剧片源，请在设置中确认已启用量子、金鹰等 JSON 采集站</p>
            </div>
          ) : (
            <div className="space-y-8">
              {(shortsOverview?.sections ?? []).map((section, sIdx) => {
                const visibleItems = hideWatched
                  ? section.items.filter(it => !isMovieItemWatched(it))
                  : section.items;
                if (visibleItems.length === 0) return null;
                return (
                  <section key={section.id}>
                    <div className="mb-3 flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <h2 className="truncate text-base font-semibold tracking-tight text-white">
                          {section.title}
                        </h2>
                        <span className="hidden rounded bg-white/[0.06] px-1.5 py-0.5 text-[11px] text-zinc-400 sm:inline">
                          {section.siteName}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          updateUrlParams({ view: 'shorts', scat: section.id, page: null });
                          window.scrollTo({ top: 0, behavior: 'smooth' });
                        }}
                        className="inline-flex shrink-0 items-center gap-0.5 py-1 text-xs text-zinc-400 transition-colors hover:text-amber-300"
                      >
                        查看更多
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4 lg:grid-cols-6 lg:gap-4">
                      {visibleItems.map((item, idx) => {
                        const fav = lookupWatchFavorite(watchStatusIndex, {
                          siteKey: item.sourceKey,
                          vodId: item.vod_id,
                          title: item.vod_name,
                        });
                        return (
                          <MovieCard
                            key={`${section.id}_${item.vod_id}_${idx}`}
                            title={item.vod_name}
                            pic={item.vod_pic}
                            remarks={item.vod_remarks}
                            badge={section.isLatest ? item.type_name || '短剧' : undefined}
                            watchStatus={fav?.status ?? null}
                            priority={sIdx === 0 && idx < 6}
                            onPointerEnter={e => {
                              if (item.sourceKey && item.vod_id) {
                                scheduleHoverIntent(e.currentTarget, () =>
                                  prefetchSpiderDetail(queryClient, item.sourceKey!, item.vod_id),
                                );
                              }
                            }}
                            onPointerLeave={e => cancelHoverIntent(e.currentTarget)}
                            onPointerDown={() => {
                              if (item.sourceKey && item.vod_id) {
                                prefetchSpiderDetail(queryClient, item.sourceKey, item.vod_id);
                              }
                            }}
                            onClick={() => openShortDrama(item)}
                          />
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          )
        ) : displayedShortItems.length === 0 ? (
          <div className="flex min-h-[240px] flex-col items-center justify-center gap-3 rounded-2xl border border-white/8 bg-[#12141a] p-6 text-center text-sm text-zinc-400">
            <p>
              {hiddenShortCount > 0
                ? `本页 ${hiddenShortCount} 部短剧均已标记为「已看」`
                : '当前短剧题材暂无内容，试试切换其他题材'}
            </p>
            {hiddenShortCount > 0 && (
              <button
                type="button"
                onClick={toggleHideWatched}
                className="h-9 rounded-lg border border-white/12 bg-white/8 px-4 text-xs font-medium text-zinc-200 hover:bg-white/14"
              >
                显示已看短剧
              </button>
            )}
          </div>
        ) : (
          <>
            {hiddenShortCount > 0 && (
              <div className="mb-3 flex items-center justify-between rounded-xl border border-white/10 bg-[#12141a] px-3.5 py-2 text-xs text-zinc-300">
                <span>已隐藏本页 {hiddenShortCount} 部已看短剧</span>
                <button
                  type="button"
                  onClick={toggleHideWatched}
                  className="text-amber-300 hover:text-amber-200"
                >
                  显示全部
                </button>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4 lg:grid-cols-5 lg:gap-5">
              {displayedShortItems.map((item, idx) => {
                const fav = lookupWatchFavorite(watchStatusIndex, {
                  siteKey: item.sourceKey,
                  vodId: item.vod_id,
                  title: item.vod_name,
                });
                return (
                  <MovieCard
                    key={`${activeShortTab.id}_${item.vod_id}_${idx}`}
                    title={item.vod_name}
                    pic={item.vod_pic}
                    remarks={item.vod_remarks}
                    badge={activeShortTab.isLatest ? item.type_name || '短剧' : undefined}
                    watchStatus={fav?.status ?? null}
                    priority={idx < 6}
                    onPointerEnter={e => {
                      if (item.sourceKey && item.vod_id) {
                        scheduleHoverIntent(e.currentTarget, () =>
                          prefetchSpiderDetail(queryClient, item.sourceKey!, item.vod_id),
                        );
                      }
                    }}
                    onPointerLeave={e => cancelHoverIntent(e.currentTarget)}
                    onPointerDown={() => {
                      if (item.sourceKey && item.vod_id) {
                        prefetchSpiderDetail(queryClient, item.sourceKey, item.vod_id);
                      }
                    }}
                    onClick={() => openShortDrama(item)}
                  />
                );
              })}
            </div>

            <div className="mt-8 flex items-center justify-center gap-3">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => {
                  updateUrlParams({ page: page - 1 > 1 ? String(page - 1) : null });
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                className="h-10 rounded-lg border border-white/10 bg-[#12141a] px-4 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35 sm:h-9"
              >
                上一页
              </button>
              <span className="text-xs text-zinc-400 tabular-nums">
                第 {page} 页
                {shortsListData?.pageCount && shortsListData.pageCount > 1
                  ? ` / ${shortsListData.pageCount}`
                  : ''}
              </span>
              <button
                type="button"
                disabled={Boolean(shortsListData && !shortsListData.hasMore)}
                onClick={() => {
                  updateUrlParams({ page: String(page + 1) });
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                className="h-10 rounded-lg border border-white/10 bg-[#12141a] px-4 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35 sm:h-9"
              >
                下一页
              </button>
            </div>
          </>
        )
      ) : videos.length === 0 ? (
        <div className="flex min-h-[240px] flex-col items-center justify-center gap-3 rounded-2xl border border-white/8 bg-[#12141a] p-6 text-center text-sm text-zinc-400">
          <p>
            {hiddenVideoCount > 0
              ? `本页 ${hiddenVideoCount} 部影片均已标记为「已看」`
              : isDoubanFilter
                ? '没有符合当前筛选条件的豆瓣条目，试试减少标签组合或放宽评分/年代'
                : '当前分类暂无内容，请切换其他分类试试'}
          </p>
          {hiddenVideoCount > 0 && (
            <button
              type="button"
              onClick={toggleHideWatched}
              className="h-9 rounded-lg border border-white/12 bg-white/8 px-4 text-xs font-medium text-zinc-200 hover:bg-white/14"
            >
              显示已看影片
            </button>
          )}
        </div>
      ) : (
        <>
          {hiddenVideoCount > 0 && (
            <div className="mb-3 flex items-center justify-between rounded-xl border border-white/10 bg-[#12141a] px-3.5 py-2 text-xs text-zinc-300">
              <span>已隐藏本页 {hiddenVideoCount} 部已看影片</span>
              <button
                type="button"
                onClick={toggleHideWatched}
                className="text-amber-300 hover:text-amber-200"
              >
                显示全部
              </button>
            </div>
          )}
          {resolvingDoubanTitle && (
            <div className="mb-3 flex items-center gap-2 rounded-xl border border-amber-400/25 bg-amber-400/[0.07] px-3.5 py-2 text-xs text-amber-200">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
              <span>正在为「{resolvingDoubanTitle}」匹配 TMDB 作品页…</span>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4 lg:grid-cols-5 lg:gap-5">
            {videos.map((item, idx) => {
              const fav = lookupWatchFavorite(watchStatusIndex, {
                siteKey: item.sourceKey,
                vodId: item.vod_id,
                title: item.vod_name,
              });
              return (
                <MovieCard
                  key={`${item.sourceKey || 'douban'}_${item.vod_id}_${idx}`}
                  title={item.vod_name}
                  pic={item.vod_pic}
                  remarks={item.vod_remarks}
                  watchStatus={fav?.status ?? null}
                  priority={idx < 6}
                  onPointerEnter={e =>
                    scheduleHoverIntent(
                      e.currentTarget,
                      () =>
                        void resolveDoubanMatchCached(
                          {
                            vodName: item.vod_name,
                            year: item.vod_year,
                            inferredTv: inferDoubanIsTv(item),
                          },
                          queryClient,
                        ),
                      120,
                    )
                  }
                  onPointerLeave={e => cancelHoverIntent(e.currentTarget)}
                  onClick={() => void openDoubanItem(item)}
                />
              );
            })}
          </div>

          {/* 分页控件 */}
          <div className="mt-8 flex items-center justify-center gap-3">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => {
                updateUrlParams({ page: page - 1 > 1 ? String(page - 1) : null });
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className="h-10 rounded-lg border border-white/10 bg-[#12141a] px-4 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35 sm:h-9"
            >
              上一页
            </button>
            <span className="text-xs text-zinc-400 tabular-nums">第 {page} 页</span>
            <button
              type="button"
              disabled={Boolean(isDoubanFilter && doubanFiltered && !doubanFiltered.hasMore)}
              onClick={() => {
                updateUrlParams({ page: String(page + 1) });
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className="h-10 rounded-lg border border-white/10 bg-[#12141a] px-4 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35 sm:h-9"
            >
              下一页
            </button>
          </div>
        </>
      )}
    </div>
  );
}
